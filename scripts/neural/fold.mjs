// A phone's card stops between two programs, and spends more time on that than on RIFE's sums. Each of the network's blocks is
// four of them: y = leaky(beta * convolution(x) + x). As the convolution keeps the size and the number of planes, beta goes into
// its weights and x into the middle of its kernel, and one program does all four with the same result (`fold`). What comes before
// each of its four parts is one program too, in place of some twenty (`gather`, and `core/gather.cpp`, which does the sums).

const HALVES = 0x01306b47;

const toFloat = (half) => {
  const sign = half & 0x8000 ? -1 : 1;
  const [power, rest] = [(half >> 10) & 31, half & 1023];
  if (power === 31) return rest ? NaN : sign * Infinity;
  return power ? sign * 2 ** (power - 15) * (1 + rest / 1024) : sign * 2 ** -24 * rest;
};

const toHalf = (value) => {
  const sign = value < 0 || Object.is(value, -0) ? 0x8000 : 0;
  const size = Math.abs(value);
  if (!(size < 65520)) throw new Error("RIFE has a weight that is too large for half precision.");
  const power = Math.max(-14, Math.min(15, Math.floor(Math.log2(size || 2 ** -24))));
  // A number rounded up to the next power carries over by itself.
  const steps = Math.round(size / 2 ** (power - 10));
  return sign | (steps < 1024 ? steps : ((power + 15) << 10) + steps - 1024);
};

/** The layers of ncnn's text, in order. */
export function parse(graph) {
  const [magic, , ...lines] = graph.split(/\r?\n/).filter((line) => line.trim());
  const layers = lines.map((line) => {
    const words = line.trim().split(/\s+/);
    const [type, name, ins, outs] = words;
    const from = 4 + Number(ins);
    const to = from + Number(outs);
    return { type, name, inputs: words.slice(4, from), outputs: words.slice(from, to), given: new Map(words.slice(to).map((word) => word.split(/=(.*)/s).slice(0, 2))) };
  });
  return { magic, layers };
}

const written = ({ magic, layers }) => {
  const blobs = layers.reduce((sum, layer) => sum + layer.outputs.length, 0);
  const lines = layers.map(({ type, name, inputs, outputs, given }) =>
    [type, name, inputs.length, outputs.length, ...inputs, ...outputs, ...[...given].map(([key, value]) => `${key}=${value}`)].join(" "));
  return [magic, `${layers.length} ${blobs}`, ...lines, ""].join("\n");
};

/** Takes the weights apart by layer. Each part's `numbers` can be changed, and `joined` puts them together again. */
function partsOf(layers, weights) {
  let at = 0;
  const floats = (count) => {
    const numbers = Float32Array.from({ length: count }, (_, i) => weights.readFloatLE(at + 4 * i));
    at += 4 * count;
    return numbers;
  };
  const parts = new Map();
  for (const { type, name, given } of layers) {
    if (type === "MemoryData") {
      parts.set(name, { numbers: floats([0, 1, 2].reduce((size, key) => size * (Number(given.get(String(key))) || 1), 1)) });
    } else if (type === "Convolution" || type === "Deconvolution") {
      const tag = weights.readUInt32LE(at);
      at += 4;
      if (tag !== 0 && tag !== HALVES) throw new Error(`RIFE's ${name} is stored in a way fold.mjs doesn't know.`);
      const count = Number(given.get("6"));
      let numbers;
      if (tag === HALVES) {
        numbers = Float32Array.from({ length: count }, (_, i) => toFloat(weights.readUInt16LE(at + 2 * i)));
        at += Math.ceil((2 * count) / 4) * 4;
      } else numbers = floats(count);
      parts.set(name, { tag, numbers, bias: given.get("5") === "1" ? floats(Number(given.get("0"))) : new Float32Array() });
    }
  }
  if (at !== weights.length) throw new Error("RIFE's weights don't match its graph.");
  return parts;
}

function joined(layers, parts) {
  const all = [];
  for (const { name } of layers) {
    const part = parts.get(name);
    if (!part) continue;
    if (part.tag !== undefined) {
      const head = Buffer.alloc(4);
      head.writeUInt32LE(part.tag);
      all.push(head);
    }
    if (part.tag === HALVES) {
      const halves = Buffer.alloc(Math.ceil((2 * part.numbers.length) / 4) * 4);
      part.numbers.forEach((value, i) => halves.writeUInt16LE(toHalf(value), 2 * i));
      all.push(halves);
    } else all.push(Buffer.from(part.numbers.buffer));
    if (part.bias) all.push(Buffer.from(part.bias.buffer));
  }
  return Buffer.concat(all);
}

/** `graph` and `weights` with every such block as one convolution, and how many there were. */
export function fold(graph, weights) {
  const { magic, layers } = parse(graph);
  const parts = partsOf(layers, weights);
  const from = new Map(layers.flatMap((layer) => layer.outputs.map((blob) => [blob, layer])));
  const into = new Map(layers.flatMap((layer) => layer.inputs.map((blob) => [blob, layer])));
  const gone = new Set();
  let blocks = 0;
  for (const split of layers) {
    if (split.type !== "Split" || split.outputs.length !== 2) continue;
    const conv = split.outputs.map((blob) => into.get(blob)).find((layer) => layer?.type === "Convolution");
    const planes = Number(conv?.given.get("0"));
    const same = conv && conv.given.get("1") === "3" && !conv.given.has("3") && conv.given.get("4") === "1" && !conv.given.has("9") && Number(conv.given.get("6")) === planes * planes * 9;
    if (!same) continue;
    const times = into.get(conv.outputs[0]);
    const beta = from.get(times?.inputs[1]);
    const plus = into.get(times?.outputs[0]);
    const leaky = into.get(plus?.outputs[0]);
    const block = times?.type === "BinaryOp" && times.given.get("0") === "2" && beta?.type === "MemoryData" && parts.get(beta.name).numbers.length === planes
      && plus?.type === "BinaryOp" && !plus.given.size && split.outputs.includes(plus.inputs[1]) && leaky?.type === "ReLU";
    if (!block) continue;
    const { numbers, bias } = parts.get(conv.name);
    const betas = parts.get(beta.name).numbers;
    for (let out = 0; out < planes; out++) {
      for (let i = 0; i < planes * 9; i++) numbers[out * planes * 9 + i] *= betas[out];
      numbers[(out * planes + out) * 9 + 4] += 1;
      bias[out] *= betas[out];
    }
    conv.inputs = [...split.inputs];
    conv.outputs = [...leaky.outputs];
    conv.given.set("9", "2").set("-23310", `1,${leaky.given.get("0")}`);
    into.set(conv.inputs[0], conv);
    for (const layer of [split, beta, times, plus, leaky]) gone.add(layer);
    blocks++;
  }
  const left = layers.filter((layer) => !gone.has(layer));
  return { graph: written({ magic, layers: left }), weights: joined(left, parts), blocks };
}

/** Blobs of `flownet.param`: both pictures, the features of both, and the plane that holds the moment. */
const SEEN = ["in0", "in1", "153", "165", "140"];
/** What each part leaves, and by what name the convolution after it knows what it reads. */
const LEFT = ["flow0", "flow1", "flow2", "flow3"];
const READ = [["176", "Conv_48"], ["276", "Conv_148"], ["388", "Conv_249"], ["500", "Conv_350"]];
/** The motion and its mask, which is all that is taken from the network (`network.cpp`). */
const MADE = ["572", "571"];

/** `graph` with what lies between the network's parts as one layer each, and without whatever that leaves unused. */
export function gather(graph) {
  const { magic, layers } = parse(graph);
  const named = new Map(layers.map((layer) => [layer.name, layer]));
  const known = new Set(layers.flatMap((layer) => layer.outputs));
  for (const name of [...SEEN, ...LEFT, ...MADE, ...READ.map(([blob]) => blob)]) if (!known.has(name)) throw new Error(`RIFE's graph has no ${name}: look at scripts/neural/fold.mjs`);

  // Splits only say that a blob is read more than once, and are made again at the end.
  const same = new Map(layers.filter(({ type }) => type === "Split").flatMap(({ inputs, outputs }) => outputs.map((blob) => [blob, inputs[0]])));
  const whole = layers.filter(({ type }) => type !== "Split").map((layer) => ({ ...layer, inputs: layer.inputs.map((blob) => same.get(blob) ?? blob) }));
  const made = (blob) => READ.some(([read]) => read === blob) || MADE.includes(blob) || blob === "140";
  const rest = whole.filter(({ outputs }) => !outputs.some(made));
  const kept = [{ type: "Input", name: "140", inputs: [], outputs: ["140"], given: new Map() }, ...rest];
  for (const [found, [blob, reader]] of READ.entries()) {
    const at = kept.findIndex(({ name }) => name === reader);
    if (named.get(reader)?.type !== "Convolution" || at < 0) throw new Error(`RIFE's graph has no ${reader}: look at scripts/neural/fold.mjs`);
    kept[at] = { ...kept[at], inputs: [blob] };
    kept.splice(at, 0, { type: "rife.Gather", name: `gather${found}`, inputs: [...SEEN, ...LEFT.slice(0, found)], outputs: [blob], given: new Map([["0", String(found)]]) });
  }
  kept.push({ type: "rife.Gather", name: "gather4", inputs: LEFT, outputs: MADE, given: new Map([["0", "4"]]) });

  const wanted = new Set([...SEEN, ...MADE]);
  const used = kept.toReversed().filter((layer) => {
    if (!layer.outputs.some((blob) => wanted.has(blob))) return false;
    for (const blob of layer.inputs) wanted.add(blob);
    return true;
  }).reverse();

  const readers = new Map();
  for (const blob of used.flatMap((layer) => layer.inputs)) readers.set(blob, (readers.get(blob) ?? 0) + 1);
  const given = new Map();
  const next = (blob) => {
    if (readers.get(blob) === 1) return blob;
    const number = given.get(blob) ?? 0;
    given.set(blob, number + 1);
    return `${blob}_${number}`;
  };
  const split = used.flatMap((layer) => {
    const own = { ...layer, inputs: layer.inputs.map(next) };
    const parts = layer.outputs.filter((blob) => readers.get(blob) > 1);
    return [own, ...parts.map((blob) => ({ type: "Split", name: `split_${blob}`, inputs: [blob], outputs: Array.from({ length: readers.get(blob) }, (_, i) => `${blob}_${i}`), given: new Map() }))];
  });
  return written({ magic, layers: split });
}

/** The network as the phone's library has it. */
export function forPhone(graph, weights) {
  const folded = fold(graph, weights);
  if (folded.blocks !== 32) throw new Error(`RIFE has ${folded.blocks} blocks to fold, not 32: look at scripts/neural/fold.mjs`);
  return { graph: gather(folded.graph), weights: folded.weights };
}
