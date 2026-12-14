// The globals the browser, Node and React Native all have, declared only as far as this package uses them. Only this
// folder's tsconfig reads the file (the apps bring the full declarations), so it sits outside src.
declare class URLSearchParams {
  constructor(init?: Record<string, string>);
  get(name: string): string | null;
  toString(): string;
}

declare class URL {
  constructor(url: string);
  static canParse(url: string): boolean;
  protocol: string;
  readonly username: string;
  readonly password: string;
  readonly host: string;
  readonly hostname: string;
  readonly port: string;
  readonly pathname: string;
  search: string;
  readonly searchParams: URLSearchParams;
  hash: string;
  readonly href: string;
}

declare class TextEncoder {
  encode(input: string): Uint8Array;
}
