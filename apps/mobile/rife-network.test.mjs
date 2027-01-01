import { expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { fold, gather, parse } from "../../scripts/neural/fold.mjs";

// The phone's RIFE is the network of the PC in fewer programs (`scripts/neural/fold.mjs`). That the whole of it draws the same picture is
// seen with `neural-bench`, which needs a graphics card.

const SIDE = 4;

/** A 3 by 3 convolution that keeps the size, over `planes` planes of numbers. */
const convolved = ({ numbers, bias }, planes, picture) =>
  Array.from({ length: planes }, (_, out) =>
    Array.from({ length: SIDE * SIDE }, (_, at) => {
      const [x, y] = [at % SIDE, Math.floor(at / SIDE)];
      let sum = bias[out];
      for (let from = 0; from < planes; from++)
        for (let k = 0; k < 9; k++) {
          const [px, py] = [x + (k % 3) - 1, y + Math.floor(k / 3) - 1];
          if (px >= 0 && py >= 0 && px < SIDE && py < SIDE) sum += numbers[(out * planes + from) * 9 + k] * picture[from][py * SIDE + px];
        }
      return sum;
    }));

const leaky = (value) => (value < 0 ? 0.2 * value : value);

function floats(list) {
  return Buffer.from(Float32Array.from(list).buffer);
}

const value = fc.integer({ min: -16, max: 16 }).map((whole) => whole / 8);

holds(
  "a block of RIFE folded into one convolution gives what its four programs gave",
  [fc.integer({ min: 1, max: 3 }).chain((planes) => fc.record({
    planes: fc.constant(planes),
    beta: fc.array(value, { minLength: planes, maxLength: planes }),
    numbers: fc.array(value, { minLength: planes * planes * 9, maxLength: planes * planes * 9 }),
    bias: fc.array(value, { minLength: planes, maxLength: planes }),
    picture: fc.array(fc.array(value, { minLength: SIDE * SIDE, maxLength: SIDE * SIDE }), { minLength: planes, maxLength: planes }),
  }))],
  ({ planes, beta, numbers, bias, picture }) => {
    const graph = [
      "7767517", "7 9",
      `MemoryData beta 0 1 beta 0=1 1=1 2=${planes}`, "Input in 0 1 a", "Split s 1 2 a a0 a1", `Convolution c 1 1 a1 b 0=${planes} 1=3 4=1 5=1 6=${planes * planes * 9}`,
      "BinaryOp mul 2 1 b beta d 0=2", "BinaryOp add 2 1 d a0 e", "ReLU r 1 1 e out 0=2.000000e-01", "",
    ].join("\n");
    const folded = fold(graph, Buffer.concat([floats(beta), Buffer.alloc(4), floats(numbers), floats(bias)]));
    expect(folded.blocks).toBe(1);
    const [, conv] = parse(folded.graph).layers;
    expect([conv.type, conv.inputs, conv.outputs, conv.given.get("9"), conv.given.get("-23310")]).toEqual(["Convolution", ["a"], ["out"], "2", "1,2.000000e-01"]);

    const read = Array.from({ length: (folded.weights.length - 4) / 4 }, (_, i) => folded.weights.readFloatLE(4 + 4 * i));
    const one = convolved({ numbers: read.slice(0, numbers.length), bias: read.slice(numbers.length) }, planes, picture);
    const four = convolved({ numbers, bias }, planes, picture);
    for (let plane = 0; plane < planes; plane++)
      for (let at = 0; at < SIDE * SIDE; at++) expect(leaky(one[plane][at])).toBeCloseTo(leaky(beta[plane] * four[plane][at] + picture[plane][at]), 3);
  },
);

/** A graph with the names `gather` goes by. `extra` layers stand between the parts, as the real one has some twenty there. */
function skeleton(extra) {
  const lines = ["Input in0 0 1 in0", "Input in1 0 1 in1", "Input in2 0 1 in2", "BinaryOp m 1 1 in2 140 0=2", "Convolution f0 1 1 in0 153 0=4", "Convolution f1 1 1 in1 165 0=4"];
  let last = "140";
  for (const [part, [read, reader]] of [["176", "Conv_48"], ["276", "Conv_148"], ["388", "Conv_249"], ["500", "Conv_350"]].entries()) {
    for (let k = 0; k < extra; k++) lines.push(`Crop crop${part}_${k} 1 1 ${last} x${part}_${k}`), (last = `x${part}_${k}`);
    lines.push(`Concat join${part} 2 1 ${last} 153 ${read}`, `Interp small${part} 1 1 ${read} y${part}`, `Convolution ${reader} 1 1 y${part} z${part} 0=8`, `PixelShuffle big${part} 1 1 z${part} flow${part}`);
    last = `flow${part}`;
  }
  lines.push(`Crop a 1 1 ${last} 572`, `Crop b 1 1 ${last} 571`, "BinaryOp end 2 1 572 571 out0");
  return ["7767517", `${lines.length} ${lines.length}`, ...lines, ""].join("\n");
}

holds("between RIFE's parts one layer is left, each blob is made before it is read, and read by one layer alone", [fc.integer({ min: 0, max: 6 })], (extra) => {
  const { layers } = parse(gather(skeleton(extra)));
  const ready = new Set();
  for (const { inputs, outputs } of layers) {
    for (const blob of inputs) expect(ready.delete(blob)).toBe(true);
    for (const blob of outputs) ready.add(blob);
  }
  expect([...ready].sort()).toEqual(["571", "572"]);
  const own = layers.filter(({ type }) => type !== "Split");
  expect(own.filter(({ type }) => type === "rife.Gather").map(({ inputs }) => inputs.length)).toEqual([5, 6, 7, 8, 4]);
  expect(own.filter(({ type }) => type === "Crop" || type === "Concat" || type === "Interp")).toEqual([]);
  for (const reader of ["Conv_48", "Conv_148", "Conv_249", "Conv_350"]) expect(own[own.findIndex(({ name }) => name === reader) - 1].type).toBe("rife.Gather");
});
