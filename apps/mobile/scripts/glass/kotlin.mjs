/**
 * Runs the plain arithmetic of a Kotlin file in Node: constants, data classes, objects and functions made of values, `if`,
 * `when`, calls and assignments. It is here so that the glass can be drawn with the numbers of the app itself
 * (GlassLens.kt), not with a copy that grows old. Anything it doesn't know is an error that names the line, never a guess:
 * teach it the new thing here, and kotlin.test.mjs what it should do.
 *
 * A declaration is read only when something asks for it, so the rest of a file can hold any Kotlin at all.
 */

const TOKEN =
  /(?<space>[ \t\r]+)|(?<comment>\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(?<line>\n)|(?<raw>"""[\s\S]*?""")|(?<string>"(?:[^"\\\n]|\\.)*")|(?<number>0[xX][\da-fA-F_]+|(?:\d[\d_]*)?\.?\d[\d_]*(?:[eE][+-]?\d+)?[fFL]?)|(?<name>[A-Za-z_]\w*)|(?<symbol>\?:|\?\.|!!|&&|\|\||===|!==|==|!=|<=|>=|->|\+=|-=|\*=|\/=|\.\.|::|[-+*/%=<>!(){}[\],.:;?@&|])/gy;

const CLOSES = { "(": ")", "{": "}", "[": "]" };
const MODIFIERS = new Set(["private", "internal", "public", "protected", "const", "data", "override", "inline", "abstract", "open", "lateinit", "enum", "sealed"]);
const DECLARES = new Set(["class", "object", "fun", "val", "var", "interface"]);

function tokensOf(source, file) {
  const tokens = [];
  let line = 1;
  let fresh = true;
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < source.length) {
    const at = TOKEN.lastIndex;
    const match = TOKEN.exec(source);
    if (!match) throw new Error(`${file}:${line}: can't read "${source.slice(at, at + 20)}".`);
    const [kind, text] = Object.entries(match.groups).find(([, value]) => value !== undefined);
    if (kind === "line") fresh = true;
    else if (kind !== "space" && kind !== "comment") {
      tokens.push({ kind, text, line, fresh });
      fresh = false;
    }
    line += text.split("\n").length - 1;
  }
  return tokens;
}

class Reader {
  constructor(tokens, file) {
    this.tokens = tokens;
    this.file = file;
    this.at = 0;
  }
  get next() {
    return this.tokens[this.at] ?? { kind: "end", text: "the end", line: this.tokens.at(-1)?.line, fresh: true };
  }
  fail(what) {
    throw new Error(`${this.file}:${this.next.line}: ${what} ("${this.next.text}"). Teach it to apps/mobile/scripts/glass/kotlin.mjs.`);
  }
  is(text) {
    return this.next.text === text && this.next.kind !== "string";
  }
  take(text) {
    if (!this.is(text)) return false;
    this.at++;
    return true;
  }
  need(text) {
    if (!this.take(text)) this.fail(`expected "${text}"`);
  }
  name() {
    if (this.next.kind !== "name") this.fail("expected a name");
    return this.tokens[this.at++].text;
  }
  /** Goes past a bracket and all that is in it. */
  skipGroup() {
    const close = CLOSES[this.next.text];
    this.at++;
    while (!this.is(close)) {
      if (this.next.kind === "end") this.fail(`expected "${close}"`);
      if (CLOSES[this.next.text] && this.next.kind === "symbol") this.skipGroup();
      else this.at++;
    }
    this.at++;
  }
  skipAngles() {
    let depth = 0;
    do {
      if (this.is("<")) depth++;
      if (this.is(">")) depth--;
      this.at++;
    } while (depth > 0);
  }
  /** A type says nothing about the arithmetic. */
  skipType() {
    if (this.is("(")) {
      this.skipGroup();
      this.need("->");
      return this.skipType();
    }
    this.name();
    while (this.take(".")) this.name();
    if (this.is("<")) this.skipAngles();
    this.take("?");
  }

  /** Finds the declarations of a file, a class or an object by name, each with where it starts, without reading them. */
  declarations(end) {
    const found = new Map();
    while (this.next.kind !== "end" && !(end && this.is(end))) {
      const start = this.at;
      while (this.is("@") || MODIFIERS.has(this.next.text)) {
        if (this.take("@")) {
          this.name();
          while (this.take(".")) this.name();
          if (this.is("(") && !this.next.fresh) this.skipGroup();
        } else this.at++;
      }
      if (DECLARES.has(this.next.text)) {
        const kind = this.tokens[this.at++].text;
        if (this.is("<")) this.skipAngles();
        let name = this.name();
        // `fun Type.name(` adds a function to a type.
        while (this.take(".")) name = this.name();
        if (!found.has(name)) found.set(name, { kind, start: kind === "fun" ? this.at : start, name });
      } else this.at = start + 1;
      // On to the next line, or the next `;`, that starts at the same depth with something that declares.
      while (this.next.kind !== "end" && !(end && this.is(end))) {
        if ((this.next.fresh || this.tokens[this.at - 1].text === ";") && this.at > start && (DECLARES.has(this.next.text) || MODIFIERS.has(this.next.text) || this.is("@") || this.is("init"))) break;
        if (CLOSES[this.next.text] && this.next.kind === "symbol") this.skipGroup();
        else this.at++;
      }
    }
    return found;
  }

  parameters() {
    const list = [];
    this.need("(");
    while (!this.take(")")) {
      while (MODIFIERS.has(this.next.text) || this.is("val") || this.is("var")) this.at++;
      const name = this.name();
      this.need(":");
      this.skipType();
      list.push({ name, preset: this.take("=") ? this.expression() : null });
      if (!this.is(")")) this.need(",");
    }
    return list;
  }

  block() {
    const body = [];
    this.need("{");
    while (!this.take("}")) {
      body.push(this.statement());
      while (this.take(";"));
    }
    return { type: "block", body };
  }

  statement() {
    const { line } = this.next;
    if (this.take("val") || this.take("var")) {
      const name = this.name();
      if (this.take(":")) this.skipType();
      return { type: "declare", name, value: this.take("=") ? this.expression() : null, line };
    }
    if (this.take("while")) {
      this.need("(");
      const test = this.expression();
      this.need(")");
      return { type: "while", test, body: this.branch(), line };
    }
    if (this.take("return")) return { type: "return", value: this.next.fresh || this.is("}") ? null : this.expression(), line };
    if (this.is("for") || this.is("do") || this.is("try") || this.is("fun")) this.fail("doesn't know this statement");
    const target = this.expression();
    for (const sign of ["=", "+=", "-=", "*=", "/="]) {
      if (this.take(sign)) {
        const value = this.expression();
        return { type: "assign", target, value: sign === "=" ? value : { type: "binary", sign: sign[0], a: target, b: value, line }, line };
      }
    }
    return target;
  }

  branch() {
    return this.is("{") ? this.block() : this.statement();
  }

  expression(level = 0) {
    const LEVELS = [["||"], ["&&"], ["==", "!=", "===", "!=="], ["<", ">", "<=", ">="], ["in"], ["?:"], [".."], ["+", "-"], ["*", "/", "%"]];
    if (level === LEVELS.length) return this.unary();
    let a = this.expression(level + 1);
    for (;;) {
      const { text, line, fresh, kind } = this.next;
      // These alone may start a line that goes on with the one before.
      if (kind === "string" || !LEVELS[level].includes(text) || (fresh && !["||", "&&", "?:"].includes(text))) return a;
      this.at++;
      a = { type: "binary", sign: text, a, b: this.expression(level + 1), line };
    }
  }

  unary() {
    const { line } = this.next;
    if (this.take("-")) return { type: "minus", a: this.unary(), line };
    if (this.take("!")) return { type: "not", a: this.unary(), line };
    return this.postfix(this.primary());
  }

  postfix(start) {
    let a = start;
    for (;;) {
      const { line, fresh } = this.next;
      if (this.take(".")) a = { type: "member", of: a, name: this.name(), line };
      else if (this.take("?.")) a = { type: "member", of: a, name: this.name(), safe: true, line };
      else if (this.take("!!")) continue;
      else if (fresh) return a;
      else if (this.is("<") && a.type === "name" && this.#typedCall()) this.skipAngles();
      else if (this.is("(") || (this.is("{") && ["name", "member", "call"].includes(a.type))) a = this.call(a, line);
      else if (this.take("[")) {
        a = { type: "index", of: a, index: this.expression(), line };
        this.need("]");
      } else return a;
    }
  }

  /** `ArrayList<Float>(10)`, and not `a < b`. */
  #typedCall() {
    const rest = this.tokens.slice(this.at, this.at + 12).map(({ text }) => text);
    const close = rest.indexOf(">");
    return close > 0 && rest[close + 1] === "(" && rest.slice(1, close).every((text) => /^[\w,.?<>]+$/.test(text)) && /^[A-Z]/.test(rest[1]);
  }

  call(of, line) {
    const call = { type: "call", of, list: [], named: {}, line };
    if (this.take("(")) {
      while (!this.take(")")) {
        if (this.next.kind === "name" && this.tokens[this.at + 1]?.text === "=") {
          const name = this.name();
          this.need("=");
          call.named[name] = this.expression();
        } else call.list.push(this.expression());
        if (!this.is(")")) this.need(",");
      }
    }
    if (this.is("{") && !this.next.fresh) call.list.push(this.lambda());
    return call;
  }

  lambda() {
    const start = this.at;
    this.need("{");
    const names = [];
    while (this.next.kind === "name" || this.is(",") || this.is("_")) {
      if (!this.take(",")) names.push(this.name());
    }
    const takes = names.length > 0 && this.take("->");
    if (!takes) this.at = start + 1;
    const body = [];
    while (!this.take("}")) body.push(this.statement());
    return { type: "lambda", names: takes ? names : ["it"], body: { type: "block", body } };
  }

  /** What is between the brackets of an `if` or a `when`. */
  head() {
    this.need("(");
    const value = this.expression();
    this.need(")");
    return value;
  }

  primary() {
    const token = this.next;
    const { line } = token;
    if (token.kind === "number") {
      this.at++;
      const text = token.text.replaceAll("_", "");
      const value = Number(/^0x/i.test(text) ? text : text.replace(/[fFL]$/, ""));
      return { type: "value", value, whole: /^(0x[\da-f]+|\d+)L?$/i.test(text), line };
    }
    if (token.kind === "string") {
      this.at++;
      if (/(?<!\\)\$/.test(token.text)) this.fail("doesn't know a value inside a text");
      return { type: "value", value: JSON.parse(token.text), line };
    }
    if (token.kind === "raw") {
      this.at++;
      return { type: "value", value: token.text.slice(3, -3), line };
    }
    if (this.take("(")) {
      const value = this.expression();
      this.need(")");
      return { type: "group", a: value, line };
    }
    if (this.take("if")) {
      const test = this.head();
      const then = this.branch();
      this.take(";");
      return { type: "if", test, then, other: this.take("else") ? this.branch() : null, line };
    }
    if (this.take("when")) {
      const subject = this.is("(") ? this.head() : null;
      const cases = [];
      this.need("{");
      while (!this.take("}")) {
        const tests = [];
        if (!this.take("else")) do tests.push(this.expression()); while (this.take(","));
        this.need("->");
        cases.push({ tests, body: this.branch() });
        this.take(";");
      }
      return { type: "when", subject, cases, line };
    }
    if (token.kind === "name") {
      this.at++;
      if (token.text === "null") return { type: "value", value: null, line };
      if (token.text === "true" || token.text === "false") return { type: "value", value: token.text === "true", line };
      return { type: "name", name: token.text, line };
    }
    return this.fail("doesn't know this");
  }
}

class Return {
  constructor(value) {
    this.value = value;
  }
}

/** Names in reach: those of a function, of the object it belongs to, and of the files. */
class Scope {
  constructor(parent, self = null) {
    this.parent = parent;
    this.self = self;
    this.values = new Map();
  }
  find(name) {
    for (let scope = this; scope; scope = scope.parent) {
      if (scope.values.has(name)) return { has: true, get: () => scope.values.get(name), set: (value) => scope.values.set(name, value) };
      const { self } = scope;
      if (self && name === "this") return { has: true, get: () => self };
      if (self && typeof self === "object" && name in self) return { has: true, get: () => self[name], set: (value) => (self[name] = value) };
      const declared = scope.declared?.(name);
      if (declared) return declared;
    }
    return { has: false };
  }
}

const NUMBERS = {
  coerceIn: (x, low, high) => Math.min(Math.max(x, low), high),
  coerceAtLeast: (x, low) => Math.max(x, low),
  coerceAtMost: (x, high) => Math.min(x, high),
  toFloat: (x) => x,
  toDouble: (x) => x,
  // Also how a colour written as 0xff…  becomes the whole number Android keeps it in.
  toInt: (x) => x | 0,
  roundToInt: (x) => Math.round(x),
};
const LISTS = {
  add: (list, value) => list.push(value) > 0,
  take: (list, count) => list.slice(0, count),
  forEachIndexed: (list, act) => list.forEach((value, i) => act(i, value)),
};

const GLOBALS = {
  max: Math.max,
  min: Math.min,
  abs: Math.abs,
  ceil: Math.ceil,
  floor: Math.floor,
  sqrt: Math.sqrt,
  hypot: Math.hypot,
  exp: Math.exp,
  cos: Math.cos,
  sin: Math.sin,
  atan2: Math.atan2,
  PI: Math.PI,
  ArrayList: () => [],
  emptyList: () => [],
  floatArrayOf: (...values) => values,
  listOf: (...values) => values,
  Color: {
    WHITE: 0xffffffff | 0,
    BLACK: 0xff000000 | 0,
    red: (color) => (color >> 16) & 255,
    green: (color) => (color >> 8) & 255,
    blue: (color) => color & 255,
    rgb: (r, g, b) => 0xff000000 | (r << 16) | (g << 8) | b,
  },
};

/**
 * The declarations of `files` ({ name: source }), to be asked for by name. `given` stands in for what comes from Android
 * or is replaced on purpose, and wins over a declaration of the same name.
 */
export function kotlin(files, given = {}) {
  const world = new Scope(null);
  for (const [name, value] of Object.entries({ ...GLOBALS, ...given })) world.values.set(name, value);

  const declare = (scope, reader, found) => {
    const made = new Map();
    const before = scope.declared;
    scope.declared = (name) => {
      const entry = Object.hasOwn(given, name) ? undefined : found.get(name);
      if (!entry) return before?.(name);
      if (!made.has(name)) {
        reader.at = entry.start;
        made.set(name, make(entry, reader, scope));
      }
      const value = made.get(name);
      return { has: true, get: () => (typeof value === "function" && value.lazy ? value() : value), set: (next) => made.set(name, next) };
    };
  };

  function make({ kind, name }, reader, scope) {
    if (kind === "fun") return functionOf(reader, scope);
    while (reader.next.text !== kind) reader.at++;
    reader.at++;
    reader.name();
    if (kind === "val" || kind === "var") {
      if (reader.take(":")) reader.skipType();
      if (reader.take("by")) reader.fail(`"${name}" is made in a way it doesn't know; give it a stand-in`);
      if (reader.take("get")) {
        reader.need("(");
        reader.need(")");
        const body = reader.is("{") ? reader.block() : (reader.need("="), reader.expression());
        return Object.assign(() => settle(body, new Scope(scope), reader), { lazy: true });
      }
      reader.need("=");
      return run(reader.expression(), scope, reader);
    }
    if (kind === "object") {
      const members = bodyOf(reader);
      return instance(scope, members, reader, {});
    }
    if (kind === "class") {
      const parameters = reader.is("(") ? reader.parameters() : [];
      const members = reader.is("{") ? bodyOf(reader) : new Map();
      const create = (list, named) => instance(scope, members, reader, bind(parameters, list, named, scope, reader, name));
      return Object.assign((...list) => create(list, {}), { withNames: create });
    }
    return reader.fail(`doesn't know "${name}"`);
  }

  function bodyOf(reader) {
    reader.need("{");
    return reader.declarations("}");
  }

  /** An object of a class: its values can be read and set, and what the class works out is worked out when asked for. */
  function instance(scope, members, reader, values) {
    const self = { ...values };
    const holder = new Scope(scope, self);
    declare(holder, reader, members);
    for (const name of members.keys()) {
      if (name in self || Object.hasOwn(given, name)) continue;
      Object.defineProperty(self, name, { enumerable: true, configurable: true, get: () => holder.declared(name).get(), set: (value) => holder.declared(name).set(value) });
    }
    return self;
  }

  function bind(parameters, list, named, scope, reader, what) {
    const values = {};
    const inside = new Scope(scope);
    if (list.length > parameters.length) throw new Error(`${reader.file}: too many values for ${what}.`);
    for (const name of Object.keys(named)) if (!parameters.some((parameter) => parameter.name === name)) throw new Error(`${reader.file}: ${what} takes no "${name}".`);
    parameters.forEach(({ name, preset }, i) => {
      if (i < list.length) values[name] = list[i];
      else if (name in named) values[name] = named[name];
      else if (preset) values[name] = run(preset, inside, reader);
      else throw new Error(`${reader.file}: ${what} needs "${name}".`);
      inside.values.set(name, values[name]);
    });
    return values;
  }

  function functionOf(reader, scope) {
    const parameters = reader.parameters();
    if (reader.take(":")) reader.skipType();
    const body = reader.take("=") ? reader.expression() : reader.block();
    const call = (list, named, self = null) => {
      const inside = new Scope(scope, self);
      for (const [name, value] of Object.entries(bind(parameters, list, named, scope, reader, "a function"))) inside.values.set(name, value);
      return settle(body, inside, reader);
    };
    return Object.assign((...list) => call(list, {}), { withNames: call });
  }

  function settle(body, scope, reader) {
    try {
      return run(body, scope, reader);
    } catch (thrown) {
      if (thrown instanceof Return) return thrown.value;
      throw thrown;
    }
  }

  function run(node, scope, reader) {
    const fail = (what) => {
      throw new Error(`${reader.file}:${node.line}: ${what}. Teach it to apps/mobile/scripts/glass/kotlin.mjs.`);
    };
    const value = (of) => run(of, scope, reader);
    switch (node.type) {
      case "value":
        return node.value;
      case "group":
        return value(node.a);
      case "name": {
        const found = scope.find(node.name);
        return found.has ? found.get() : fail(`doesn't know "${node.name}"`);
      }
      case "block": {
        const inside = new Scope(scope);
        let last;
        for (const each of node.body) last = run(each, inside, reader);
        return last;
      }
      case "declare":
        scope.values.set(node.name, node.value ? value(node.value) : undefined);
        return undefined;
      case "assign": {
        const next = value(node.value);
        const { target } = node;
        if (target.type === "name") {
          const found = scope.find(target.name);
          if (!found.has) fail(`doesn't know "${target.name}"`);
          found.set(next);
        } else if (target.type === "member") value(target.of)[target.name] = next;
        else if (target.type === "index") value(target.of)[value(target.index)] = next;
        else fail("can't set this");
        return undefined;
      }
      case "while":
        while (value(node.test)) value(node.body);
        return undefined;
      case "return":
        throw new Return(node.value ? value(node.value) : undefined);
      case "if":
        return value(node.test) ? value(node.then) : node.other ? value(node.other) : undefined;
      case "when": {
        const subject = node.subject ? value(node.subject) : true;
        const chosen = node.cases.find(({ tests }) => tests.length === 0 || tests.some((test) => value(test) === subject));
        return chosen ? value(chosen.body) : undefined;
      }
      case "minus":
        return -value(node.a);
      case "not":
        return !value(node.a);
      case "binary":
        return binary(node, value, fail);
      case "index":
        return value(node.of)[value(node.index)];
      case "member": {
        const of = value(node.of);
        if (of === null || of === undefined) return node.safe ? null : fail(`"${node.name}" of nothing`);
        if (Array.isArray(of) && node.name === "size") return of.length;
        return typeof of === "object" && node.name in of ? of[node.name] : fail(`doesn't know "${node.name}"`);
      }
      case "lambda":
        return (...list) => {
          const inside = new Scope(scope);
          node.names.forEach((name, i) => inside.values.set(name, list[i]));
          return run(node.body, inside, reader);
        };
      case "call":
        return call(node, scope, reader, value, fail);
      default:
        return fail(`can't work out "${node.type}"`);
    }
  }

  function binary({ sign, a, b }, value, fail) {
    if (sign === "&&") return value(a) && value(b);
    if (sign === "||") return value(a) || value(b);
    if (sign === "?:") return value(a) ?? value(b);
    const [x, y] = [value(a), value(b)];
    switch (sign) {
      case "+":
        return x + y;
      case "-":
        return x - y;
      case "*":
        return x * y;
      case "/":
        // Kotlin drops the rest when both are whole, and JavaScript can't tell.
        return b.whole ? fail("a division by a whole number") : x / y;
      case "%":
        return x % y;
      case "==":
      case "===":
        return (x ?? null) === (y ?? null);
      case "!=":
      case "!==":
        return (x ?? null) !== (y ?? null);
      case "<":
        return x < y;
      case ">":
        return x > y;
      case "<=":
        return x <= y;
      case ">=":
        return x >= y;
      default:
        return fail(`doesn't know "${sign}" here`);
    }
  }

  function call(node, scope, reader, value, fail) {
    const { of } = node;
    const list = () => node.list.map(value);
    const named = Object.fromEntries(Object.entries(node.named).map(([name, each]) => [name, value(each)]));
    const invoke = (made, self) => {
      if (typeof made !== "function") fail("can't call this");
      if (made.withNames) return made.withNames(list(), named, self);
      if (Object.keys(named).length > 0) fail("names the values of something that isn't Kotlin");
      return made(...list());
    };
    if (of.type === "name") {
      // `with(thing) { … }`: the thing's own functions are in reach inside.
      if (of.name === "with") return run(node.list[1].body, new Scope(scope, value(node.list[0])), reader);
      const found = scope.find(of.name);
      return found.has ? invoke(found.get(), scope.find("this").get?.()) : fail(`doesn't know "${of.name}"`);
    }
    if (of.type !== "member") return fail("can't call this");
    const self = value(of.of);
    if ((self === null || self === undefined) && of.safe) return null;
    const own = typeof self === "number" ? NUMBERS[of.name] : Array.isArray(self) ? LISTS[of.name] : undefined;
    if (own) return own(self, ...list());
    if (self && typeof self === "object" && of.name in self) return invoke(self[of.name], self);
    return fail(`doesn't know "${of.name}"`);
  }

  for (const [file, source] of Object.entries(files)) {
    const reader = new Reader(tokensOf(source.replace(/^\s*(package|import) .*$/gm, ""), file), file);
    declare(world, reader, reader.declarations());
  }
  return (name) => {
    const found = world.find(name);
    if (!found.has) throw new Error(`There is no "${name}" in ${Object.keys(files).join(", ")}.`);
    return found.get();
  };
}
