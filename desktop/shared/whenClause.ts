// The small subset of VS Code's "when" clauses that package.json menus and keybindings use: `false`/`true`, a bare
// context key, `!`, `==`, `!=`, `=~ /regex/flags`, `in`, `&&`, `||` and parentheses. Used by the window page (menus,
// palette, keybindings), so it must not import anything from node or electron.

export type ContextLookup = (key: string) => unknown;

type Node =
  | { type: "literal"; value: boolean }
  | { type: "key"; key: string }
  | { type: "not"; operand: Node }
  | { type: "and" | "or"; left: Node; right: Node }
  | { type: "compare"; operator: "==" | "!=" | "in"; key: string; value: string }
  | { type: "regex"; key: string; regex: RegExp };

export class WhenSyntaxError extends Error {}

type Token = { kind: "word" | "string" | "regex" | "op"; text: string; flags?: string };

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const previous = () => tokens[tokens.length - 1];
  while (i < source.length) {
    const char = source[i];
    if (/\s/.test(char)) {
      i++;
    } else if (source.startsWith("&&", i) || source.startsWith("||", i) || source.startsWith("==", i) || source.startsWith("!=", i) || source.startsWith("=~", i)) {
      let text = source.slice(i, i + 2);
      // === and !== mean the same as == and != here.
      if ((text === "==" || text === "!=") && source[i + 2] === "=") {
        i++;
      }
      tokens.push({ kind: "op", text });
      i += 2;
    } else if (char === "!" || char === "(" || char === ")") {
      tokens.push({ kind: "op", text: char });
      i++;
    } else if (char === "/" && previous()?.kind === "op" && previous().text === "=~") {
      let j = i + 1;
      let body = "";
      let inClass = false;
      while (j < source.length && (source[j] !== "/" || inClass)) {
        if (source[j] === "\\" && j + 1 < source.length) {
          body += source[j] + source[j + 1];
          j += 2;
          continue;
        }
        if (source[j] === "[") {
          inClass = true;
        } else if (source[j] === "]") {
          inClass = false;
        }
        body += source[j++];
      }
      if (j >= source.length) {
        throw new WhenSyntaxError("unterminated regular expression");
      }
      j++;
      let flags = "";
      while (j < source.length && /[a-z]/.test(source[j])) {
        flags += source[j++];
      }
      tokens.push({ kind: "regex", text: body, flags });
      i = j;
    } else if (char === "'" || char === '"') {
      const end = source.indexOf(char, i + 1);
      if (end < 0) {
        throw new WhenSyntaxError("unterminated string");
      }
      tokens.push({ kind: "string", text: source.slice(i + 1, end) });
      i = end + 1;
    } else {
      let j = i;
      while (j < source.length && !/[\s!()&|=]/.test(source[j])) {
        j++;
      }
      if (j === i) {
        throw new WhenSyntaxError(`unexpected "${char}"`);
      }
      tokens.push({ kind: "word", text: source.slice(i, j) });
      i = j;
    }
  }
  return tokens;
}

export function parseWhen(source: string): Node {
  const tokens = tokenize(source);
  let at = 0;
  const peek = () => tokens[at];
  const isOp = (text: string) => peek()?.kind === "op" && peek().text === text;
  const eatWord = (word: string) => (peek()?.kind === "word" && peek().text === word ? (at++, true) : false);

  function parseOr(): Node {
    let left = parseAnd();
    while (isOp("||")) {
      at++;
      left = { type: "or", left, right: parseAnd() };
    }
    return left;
  }
  function parseAnd(): Node {
    let left = parseUnary();
    while (isOp("&&")) {
      at++;
      left = { type: "and", left, right: parseUnary() };
    }
    return left;
  }
  function parseUnary(): Node {
    if (isOp("!")) {
      at++;
      return { type: "not", operand: parseUnary() };
    }
    if (isOp("(")) {
      at++;
      const inner = parseOr();
      if (!isOp(")")) {
        throw new WhenSyntaxError('missing ")"');
      }
      at++;
      return inner;
    }
    const token = peek();
    if (token?.kind !== "word") {
      throw new WhenSyntaxError(token ? `unexpected "${token.text}"` : "unexpected end");
    }
    at++;
    if (token.text === "true" || token.text === "false") {
      return { type: "literal", value: token.text === "true" };
    }
    if (isOp("==") || isOp("!=")) {
      const operator = peek().text as "==" | "!=";
      at++;
      const value = peek();
      if (value?.kind !== "word" && value?.kind !== "string") {
        throw new WhenSyntaxError(`${operator} needs a value`);
      }
      at++;
      return { type: "compare", operator, key: token.text, value: value.text };
    }
    if (isOp("=~")) {
      at++;
      const value = peek();
      if (value?.kind !== "regex") {
        throw new WhenSyntaxError("=~ needs /regex/");
      }
      at++;
      try {
        return { type: "regex", key: token.text, regex: new RegExp(value.text, value.flags) };
      } catch (error) {
        throw new WhenSyntaxError(`bad regular expression: ${(error as Error).message}`);
      }
    }
    if (eatWord("in")) {
      const value = peek();
      if (value?.kind !== "word") {
        throw new WhenSyntaxError("in needs a key");
      }
      at++;
      return { type: "compare", operator: "in", key: token.text, value: value.text };
    }
    return { type: "key", key: token.text };
  }

  const result = parseOr();
  if (at < tokens.length) {
    throw new WhenSyntaxError(`unexpected "${tokens[at].text}"`);
  }
  return result;
}

function evaluateNode(node: Node, lookup: ContextLookup): boolean {
  switch (node.type) {
    case "literal":
      return node.value;
    case "key":
      return Boolean(lookup(node.key));
    case "not":
      return !evaluateNode(node.operand, lookup);
    case "and":
      return evaluateNode(node.left, lookup) && evaluateNode(node.right, lookup);
    case "or":
      return evaluateNode(node.left, lookup) || evaluateNode(node.right, lookup);
    case "regex":
      return node.regex.test(String(lookup(node.key) ?? ""));
    case "compare": {
      const value = lookup(node.key);
      if (node.operator === "in") {
        const container = lookup(node.value);
        return Array.isArray(container) ? container.includes(value) : Boolean(container && typeof container === "object" && String(value) in container);
      }
      const equal = String(value ?? "") === node.value || (value === undefined && node.value === "false");
      return node.operator === "==" ? equal : !equal;
    }
  }
}

const cache = new Map<string, Node | WhenSyntaxError>();

// No clause means yes. A clause that can't be parsed means no (and `whenError` says why), so a typo hides a menu
// item instead of showing one that should be hidden.
export function evaluateWhen(source: string | undefined, lookup: ContextLookup): boolean {
  if (source === undefined || source.trim() === "") {
    return true;
  }
  let parsed = cache.get(source);
  if (!parsed) {
    try {
      parsed = parseWhen(source);
    } catch (error) {
      parsed = error instanceof WhenSyntaxError ? error : new WhenSyntaxError(String(error));
    }
    cache.set(source, parsed);
  }
  return parsed instanceof WhenSyntaxError ? false : evaluateNode(parsed, lookup);
}

export function whenError(source: string): string | undefined {
  try {
    parseWhen(source);
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}

// A lookup over a plain object; "config.argus.x" reads the flat `config` map by its full setting name.
export function lookupFrom(context: Record<string, unknown>, config: Record<string, unknown> = {}): ContextLookup {
  return (key) => (key.startsWith("config.") ? config[key.slice("config.".length)] : context[key]);
}
