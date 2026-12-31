/** Keeps what the PC answered last on the phone. See `core/kept-answers.ts`. */
import { ANSWER_NAMES, parseAnswer } from "../core/kept-answers";
import type { AnswerName, Answers } from "../core/kept-answers";
import { answerFile, readFileNow, writeFileSoon } from "./storage";

/** A download that goes on changes the answer every few seconds, so it is written at most this often. */
const WRITE_EVERY_MS = 5000;

interface Held {
  value: unknown;
  /** What the file holds. */
  written: string | null;
  timer?: ReturnType<typeof setTimeout>;
}

const held = new Map<AnswerName, Held>();

function heldOf(name: AnswerName): Held {
  let entry = held.get(name);
  if (!entry) {
    const written = readFileNow(answerFile(name));
    entry = { value: parseAnswer(name, written), written };
    held.set(name, entry);
  }
  return entry;
}

/** Undefined when the PC never answered. */
export const keptAnswer = <Name extends AnswerName>(name: Name): Answers[Name] | undefined => heldOf(name).value as Answers[Name] | undefined;

export function keepAnswer<Name extends AnswerName>(name: Name, answer: Answers[Name]): void {
  const entry = heldOf(name);
  entry.value = answer;
  entry.timer ??= setTimeout(() => {
    entry.timer = undefined;
    const text = JSON.stringify(entry.value);
    if (text === entry.written) return;
    entry.written = text;
    void writeFileSoon(answerFile(name), text).catch((error: unknown) => {
      entry.written = null;
      console.warn("Couldn't keep what the PC said.", error);
    });
  }, WRITE_EVERY_MS);
}

/** What the PC said last of one account, for the screens of that account alone. */
export const keptAccountState = (folder: string) =>
  (keptAnswer("updates")?.accounts ?? keptAnswer("account-states"))?.find((account) => account.folder === folder);

/** For unpairing; the files go with the rest of the pairing's. */
export function forgetAnswers(): void {
  for (const name of ANSWER_NAMES) {
    clearTimeout(held.get(name)?.timer);
    held.set(name, { value: undefined, written: null });
  }
}
