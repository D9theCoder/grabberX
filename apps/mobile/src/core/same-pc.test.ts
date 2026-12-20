import { expect, it } from "vitest";
import { isOtherPc } from "./same-pc";

it("takes a PC for another one only when both pins are known and differ", () => {
  const home = "http://192.168.1.5:3211";
  const away = "http://100.64.0.2:3211";
  expect(isOtherPc({ baseUrl: home }, { baseUrl: away })).toBe(false);
  expect(isOtherPc({ baseUrl: home }, { baseUrl: away, pin: "a" })).toBe(false);
  expect(isOtherPc({ baseUrl: home, pin: "a" }, { baseUrl: away, pin: "a" })).toBe(false);
  expect(isOtherPc({ baseUrl: home, pin: "a" }, { baseUrl: home, pin: "b" })).toBe(true);
});
