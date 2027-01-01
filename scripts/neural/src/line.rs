//! The thread the card is worked from, and what the player's thread sees of it. The network runs as one long piece of work
//! that has to be waited for, which the player never does: it asks for frames, and looks later whether they are there.

use std::collections::VecDeque;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

type Result<T> = std::result::Result<T, String>;

/// How many source frames back a cut can still be asked about.
const REMEMBERED: usize = 16;

/// What the thread does its work with.
pub trait Painter: Send + 'static {
    /// What says that OpenGL is done with an input.
    type Fence: Send + 'static;
    /// Takes in the frame in `input`; true when it starts another shot than the one before it.
    fn push(&mut self, input: usize, prime: bool, tier: usize) -> Result<bool>;
    fn draw(&mut self, output: usize, t: f32) -> Result<()>;
    /// How long it left the card alone on purpose since the last call, which is no part of what its work takes.
    fn rested(&mut self) -> Duration;
    fn wait(fence: Self::Fence) -> Result<()>;
}

enum Job<F> {
    Push { input: usize, fence: Option<F>, prime: bool, tier: usize, number: u64 },
    Draw { output: usize, t: f32, tier: usize, ask: u64 },
}

#[derive(Clone, Copy, PartialEq)]
enum Output {
    Free,
    /// Asked for by the draw of this number, and not begun. One given up and asked for again has two draws waiting, of which
    /// only the newer counts.
    Asked(u64),
    Drawing,
    /// Given up while it was being drawn.
    Left,
    Ready,
}

/// Nanoseconds a tier last took over a source frame, and over one of the frames made of it.
#[derive(Clone, Copy, Default)]
struct Times {
    source: Option<u64>,
    made: Option<u64>,
}

struct State {
    outputs: Vec<Output>,
    /// Outputs given back, the one that waited longest first.
    free: VecDeque<usize>,
    /// Jobs done, in the order they were asked for.
    done: u64,
    cuts: VecDeque<(u64, bool)>,
    times: Vec<Times>,
    error: Option<String>,
}

type Shared = Arc<(Mutex<State>, Condvar)>;

fn locked(shared: &Shared) -> MutexGuard<'_, State> {
    shared.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub struct Line<P: Painter> {
    jobs: Option<Sender<Job<P::Fence>>>,
    thread: Option<JoinHandle<()>>,
    shared: Shared,
    asked: u64,
    /// The last job that looks at each input, as a count of `asked`.
    uses: Vec<u64>,
    /// The inputs of the last two source frames.
    pair: Option<(usize, usize)>,
    pushes: u64,
    tier: usize,
    tiers: usize,
}

impl<P: Painter> Line<P> {
    pub fn new(painter: P, inputs: usize, outputs: usize, tiers: usize) -> Result<Self> {
        let state = State {
            outputs: vec![Output::Free; outputs],
            free: (0..outputs).collect(),
            done: 0,
            cuts: VecDeque::new(),
            times: vec![Times::default(); tiers],
            error: None,
        };
        let shared: Shared = Arc::new((Mutex::new(state), Condvar::new()));
        let (jobs, asked) = channel();
        let thread = {
            let shared = Arc::clone(&shared);
            std::thread::Builder::new().name("rife".into()).spawn(move || work(painter, &asked, &shared)).map_err(|error| format!("no thread: {error}"))?
        };
        Ok(Self { jobs: Some(jobs), thread: Some(thread), shared, asked: 0, uses: vec![0; inputs], pair: None, pushes: 0, tier: 0, tiers })
    }

    fn ask(&mut self, job: Job<P::Fence>) {
        self.asked += 1;
        if let Some(jobs) = &self.jobs {
            // A thread that ended has left its error in the state.
            jobs.send(job).ok();
        }
    }

    fn state(&self) -> Result<MutexGuard<'_, State>> {
        let state = locked(&self.shared);
        match &state.error {
            Some(error) => Err(error.clone()),
            None => Ok(state),
        }
    }

    /// The tier the next source frame goes to.
    pub fn select(&mut self, tier: usize) -> bool {
        let known = tier < self.tiers;
        if known {
            self.tier = tier;
        }
        known
    }

    /// What `tier` was found to take over a source frame and over one drawn, before there was a player.
    pub fn measured(&mut self, tier: usize, source: Duration, made: Duration) {
        locked(&self.shared).times[tier] = Times { source: Some(source.as_nanos() as u64), made: Some(made.as_nanos() as u64) };
    }

    /// Waits until nothing that was asked for looks at `input` any more; false when something still does after `patience`.
    pub fn claim(&mut self, input: usize, patience: Duration) -> Result<bool> {
        let until = self.uses[input];
        let state = self.state()?;
        let (state, _) =
            self.shared.1.wait_timeout_while(state, patience, |state| state.done < until && state.error.is_none()).unwrap_or_else(|poisoned| poisoned.into_inner());
        match &state.error {
            Some(error) => Err(error.clone()),
            None => Ok(state.done >= until),
        }
    }

    /// Asks for the frame in `input` to be taken in. Returns its number.
    pub fn push(&mut self, input: usize, fence: Option<P::Fence>, prime: bool) -> Result<u64> {
        drop(self.state()?);
        let number = self.pushes;
        let prime = prime || self.pair.is_none();
        self.ask(Job::Push { input, fence, prime, tier: self.tier, number });
        self.pushes += 1;
        // This job also lets go of what the frames before it were drawn from.
        for held in self.pair.iter().flat_map(|&(before, after)| [before, after]).chain([input]) {
            self.uses[held] = self.asked;
        }
        self.pair = Some((if prime { input } else { self.pair.map_or(input, |(_, after)| after) }, input));
        Ok(number)
    }

    /// Asks for the frame `t` of the way between the last two. None when no output is free.
    pub fn draw(&mut self, t: f32) -> Result<Option<usize>> {
        let Some((before, after)) = self.pair else { return Ok(None) };
        let mut state = self.state()?;
        let Some(output) = state.free.pop_front() else { return Ok(None) };
        let ask = self.asked;
        state.outputs[output] = Output::Asked(ask);
        drop(state);
        self.ask(Job::Draw { output, t, tier: self.tier, ask });
        self.uses[before] = self.asked;
        self.uses[after] = self.asked;
        Ok(Some(output))
    }

    pub fn ready(&self, output: usize) -> bool {
        locked(&self.shared).outputs.get(output) == Some(&Output::Ready)
    }

    /// The output is shown or given up. One not begun is never drawn, which is how a slow card catches up.
    pub fn give(&mut self, output: usize) {
        let mut state = locked(&self.shared);
        match state.outputs.get(output) {
            Some(Output::Drawing) => state.outputs[output] = Output::Left,
            Some(Output::Asked(_) | Output::Ready) => state.release(output),
            _ => {}
        }
    }

    /// Whether frame `number` starts another shot. False while that isn't known yet.
    pub fn cut(&self, number: u64) -> bool {
        locked(&self.shared).cuts.iter().any(|&(at, cut)| at == number && cut)
    }

    /// Nanoseconds `tier` takes over a source frame and the `made` frames drawn after it. None when no source frame was
    /// measured since the last call.
    pub fn cost(&self, tier: usize, made: f32) -> Option<u64> {
        let mut state = locked(&self.shared);
        let times = state.times.get_mut(tier)?;
        let drawn = made * times.made? as f32;
        Some(times.source.take()? + drawn as u64)
    }
}

impl State {
    fn release(&mut self, output: usize) {
        self.outputs[output] = Output::Free;
        self.free.push_back(output);
    }
}

impl<P: Painter> Drop for Line<P> {
    /// Nothing that waits is begun any more; what is being drawn is waited for.
    fn drop(&mut self) {
        locked(&self.shared).error = Some("closed".into());
        self.jobs = None;
        if let Some(thread) = self.thread.take() {
            thread.join().ok();
        }
    }
}

fn work<P: Painter>(mut painter: P, jobs: &Receiver<Job<P::Fence>>, shared: &Shared) {
    // The first frame after a change of tier also looks at the one before it again, so it isn't what the tier takes.
    let mut last_tier = None;
    for job in jobs {
        if locked(shared).error.is_some() {
            break;
        }
        let made = match job {
            Job::Push { input, fence, prime, tier, number } => (|| {
                fence.map_or(Ok(()), P::wait)?;
                let started = Instant::now();
                let cut = painter.push(input, prime, tier)?;
                let took = started.elapsed().saturating_sub(painter.rested()).as_nanos() as u64;
                let mut state = locked(shared);
                if last_tier == Some(tier) {
                    state.times[tier].source = Some(took);
                }
                last_tier = Some(tier);
                state.cuts.push_back((number, cut));
                if state.cuts.len() > REMEMBERED {
                    state.cuts.pop_front();
                }
                Ok(())
            })(),
            Job::Draw { output, t, tier, ask } => (|| {
                {
                    let mut state = locked(shared);
                    if state.outputs[output] != Output::Asked(ask) {
                        return Ok(());
                    }
                    state.outputs[output] = Output::Drawing;
                }
                let started = Instant::now();
                painter.draw(output, t)?;
                let took = started.elapsed().saturating_sub(painter.rested()).as_nanos() as u64;
                let mut state = locked(shared);
                state.times[tier].made = Some(took);
                if state.outputs[output] == Output::Left {
                    state.release(output)
                } else {
                    state.outputs[output] = Output::Ready
                }
                Ok(())
            })(),
        };
        let mut state = locked(shared);
        state.done += 1;
        if let Err(error) = made {
            state.error.get_or_insert(error);
        }
        drop(state);
        shared.1.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::{SyncSender, sync_channel};

    /// By output: the two inputs drawn from, and how far between them.
    type Drawn = Arc<Mutex<Vec<Option<(usize, usize, f32)>>>>;

    /// Draws by writing down what it was asked for. Each step waits for a word from the test, when it is given a `go`.
    struct Paper {
        drawn: Drawn,
        pair: (usize, usize),
        go: Option<Receiver<()>>,
        fails_at: Option<f32>,
        rests: Duration,
    }

    impl Painter for Paper {
        type Fence = ();
        fn push(&mut self, input: usize, prime: bool, _: usize) -> Result<bool> {
            self.pair = (if prime { input } else { self.pair.1 }, input);
            Ok(input == 3)
        }
        fn draw(&mut self, output: usize, t: f32) -> Result<()> {
            if let Some(go) = &self.go {
                go.recv().ok();
            }
            if self.fails_at == Some(t) {
                return Err("out of ink".into());
            }
            self.drawn.lock().unwrap()[output] = Some((self.pair.0, self.pair.1, t));
            Ok(())
        }
        fn rested(&mut self) -> Duration {
            self.rests
        }
        fn wait((): ()) -> Result<()> {
            Ok(())
        }
    }

    fn line(outputs: usize, held: bool, fails_at: Option<f32>) -> (Line<Paper>, Drawn, SyncSender<()>) {
        let drawn: Drawn = Arc::new(Mutex::new(vec![None; outputs]));
        let (word, go) = sync_channel(1000);
        let paper = Paper { drawn: Arc::clone(&drawn), pair: (0, 0), go: held.then_some(go), fails_at, rests: Duration::ZERO };
        (Line::new(paper, 5, outputs, 3).unwrap(), drawn, word)
    }

    const LONG: Duration = Duration::from_secs(10);

    fn settled(line: &Line<Paper>) {
        let state = locked(&line.shared);
        let (state, waited) = line.shared.1.wait_timeout_while(state, LONG, |state| state.done < line.asked && state.error.is_none()).unwrap();
        drop(state);
        assert!(!waited.timed_out());
    }

    #[test]
    fn a_rest_is_no_part_of_what_the_work_takes() {
        // This painter is done at once and says that it rested for longer than that.
        let paper = Paper { drawn: Arc::new(Mutex::new(vec![None; 2])), pair: (0, 0), go: None, fails_at: None, rests: LONG };
        let mut line = Line::new(paper, 5, 2, 1).unwrap();
        for input in 0..3 {
            line.push(input, None, input == 0).unwrap();
        }
        line.draw(0.5).unwrap();
        settled(&line);
        assert_eq!(line.cost(0, 1.0), Some(0));
    }

    #[test]
    fn a_frame_that_is_ready_is_the_one_last_asked_for() {
        // Every way of giving up some of the frames asked for, with fewer outputs than frames.
        for given_up in 0..32u32 {
            let (mut line, drawn, word) = line(2, true, None);
            line.push(0, None, true).unwrap();
            line.push(1, None, false).unwrap();
            let mut waiting = Vec::new();
            for k in 0..5 {
                let t = (k + 1) as f32 / 8.0;
                if let Some(output) = line.draw(t).unwrap() {
                    if given_up & (1 << k) != 0 { line.give(output) } else { waiting.push((output, t)) }
                }
            }
            (0..5).for_each(|_| word.send(()).unwrap());
            settled(&line);
            for (output, t) in waiting {
                assert!(line.ready(output));
                assert_eq!(drawn.lock().unwrap()[output], Some((0, 1, t)), "given up: {given_up:b}");
            }
        }
    }

    #[test]
    fn an_input_is_free_only_after_the_last_job_that_looks_at_it() {
        let (mut line, _, word) = line(4, true, None);
        for input in 0..3 {
            assert!(line.claim(input, LONG).unwrap());
            line.push(input, None, input == 0).unwrap();
        }
        line.draw(0.5).unwrap();
        // The draw between 1 and 2 is held up, and 0 isn't part of it.
        assert!(line.claim(0, LONG).unwrap());
        assert!(!line.claim(1, Duration::from_millis(20)).unwrap());
        assert!(!line.claim(2, Duration::from_millis(20)).unwrap());
        word.send(()).unwrap();
        assert!(line.claim(1, LONG).unwrap());
        assert!(line.claim(2, LONG).unwrap());
    }

    #[test]
    fn an_output_comes_back_after_all_the_others_and_never_while_it_is_drawn() {
        let (mut line, _, word) = line(2, true, None);
        line.push(0, None, true).unwrap();
        line.push(1, None, false).unwrap();
        let (first, second) = (line.draw(0.25).unwrap().unwrap(), line.draw(0.5).unwrap().unwrap());
        assert_ne!(first, second);
        assert_eq!(line.draw(0.75).unwrap(), None);
        while locked(&line.shared).outputs[first] != Output::Drawing {
            std::thread::yield_now();
        }
        line.give(first);
        assert_eq!(line.draw(0.75).unwrap(), None, "it is still being drawn");
        word.send(()).unwrap();
        word.send(()).unwrap();
        settled(&line);
        line.give(second);
        assert_eq!(line.draw(0.75).unwrap(), Some(first));
        word.send(()).unwrap();
    }

    #[test]
    fn a_failure_reaches_the_next_call_and_stops_the_work() {
        let (mut line, _, _word) = line(4, false, Some(0.5));
        line.push(0, None, true).unwrap();
        line.push(1, None, false).unwrap();
        let output = line.draw(0.5).unwrap().unwrap();
        settled(&line);
        assert!(!line.ready(output));
        assert_eq!(line.draw(0.25), Err("out of ink".into()));
        assert_eq!(line.push(2, None, false), Err("out of ink".into()));
        assert_eq!(line.claim(0, LONG), Err("out of ink".into()));
    }

    #[test]
    fn cuts_and_times_are_told_by_frame_and_tier() {
        let (mut line, _, _word) = line(8, false, None);
        for input in 0..5 {
            assert_eq!(line.push(input, None, input == 0).unwrap(), input as u64);
            line.draw(0.5).unwrap();
        }
        settled(&line);
        assert_eq!((0..5).map(|number| line.cut(number)).collect::<Vec<_>>(), [false, false, false, true, false]);
        assert!(line.cost(0, 1.0).is_some());
        assert!(line.cost(0, 1.0).is_none(), "nothing new was measured");
        assert!(line.cost(1, 1.0).is_none(), "another tier never ran");
        assert!(line.select(2) && !line.select(3));
        line.measured(2, Duration::from_nanos(70), Duration::from_nanos(10));
        assert_eq!(line.cost(2, 3.0), Some(100), "known before anything was drawn there");
    }

    #[test]
    fn closing_waits_for_no_more_than_what_was_begun() {
        let (mut line, drawn, word) = line(4, true, None);
        line.push(0, None, true).unwrap();
        for t in [0.25, 0.5, 0.75] {
            line.draw(t).unwrap();
        }
        word.send(()).unwrap();
        drop(word);
        drop(line);
        assert!(drawn.lock().unwrap().iter().flatten().count() <= 3);
    }
}
