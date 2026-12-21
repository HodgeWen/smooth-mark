/**
 * 零依赖代码词法高亮 Worker。
 * 输出扁平 Uint32Array：[tokenType, startOffset, endOffset] × N（UTF-16 偏移，升序不重叠）。
 */

export const TOKEN = {
  keyword: 1,
  string: 2,
  comment: 3,
  number: 4,
  type: 5,
  operator: 6,
}

function isSpace(code) {
  return code === 32 || code === 9 || code === 10 || code === 13
}

function isDigit(code) {
  return code >= 48 && code <= 57
}

function isAlpha(code) {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function isIdStart(code) {
  return isAlpha(code) || code === 95 || code === 36 || code >= 128
}

function isIdPart(code) {
  return isIdStart(code) || isDigit(code)
}

function pushToken(out, type, start, end) {
  if (end > start) out.push(type, start, end)
}

function scanQuoted(code, start, quoteCode, options = {}) {
  const length = code.length
  const multiline = options.multiline === true
  const doubleEscape = options.doubleEscape === true
  let i = start + 1
  while (i < length) {
    const c = code.charCodeAt(i)
    if (c === 92 && options.backslash !== false) {
      i += 2
      continue
    }
    if (c === quoteCode) {
      if (doubleEscape && code.charCodeAt(i + 1) === quoteCode) {
        i += 2
        continue
      }
      return i + 1
    }
    if (!multiline && (c === 10 || c === 13)) return i
    i++
  }
  return length
}

function scanLineComment(code, start) {
  let i = start
  while (i < code.length && code.charCodeAt(i) !== 10 && code.charCodeAt(i) !== 13) i++
  return i
}

function scanBlockComment(code, start, nested) {
  let i = start + 2
  let depth = 1
  while (i < code.length) {
    const c = code.charCodeAt(i)
    if (nested && c === 47 && code.charCodeAt(i + 1) === 42) {
      depth++
      i += 2
      continue
    }
    if (c === 42 && code.charCodeAt(i + 1) === 47) {
      depth--
      i += 2
      if (depth === 0) return i
      continue
    }
    i++
  }
  return code.length
}

function scanNumber(code, start) {
  const length = code.length
  let i = start
  if (code.charCodeAt(i) === 46) i++
  if (code.charCodeAt(i) === 45 || code.charCodeAt(i) === 43) i++
  let c = code.charCodeAt(i)
  if (c === 48) {
    const next = code.charCodeAt(i + 1)
    if (next === 120 || next === 88 || next === 98 || next === 66 || next === 111 || next === 79) {
      i += 2
      while (i < length) {
        c = code.charCodeAt(i)
        if (isDigit(c) || isAlpha(c) || c === 95) i++
        else break
      }
      return i
    }
  }
  while (i < length) {
    c = code.charCodeAt(i)
    if (isDigit(c) || c === 95) {
      i++
      continue
    }
    if (c === 46) {
      i++
      continue
    }
    if (c === 101 || c === 69) {
      i++
      if (code.charCodeAt(i) === 43 || code.charCodeAt(i) === 45) i++
      continue
    }
    break
  }
  c = code.charCodeAt(i)
  if (
    c === 110 || // n / u / l / i / f
    c === 117 ||
    c === 108 ||
    c === 105 ||
    c === 102
  ) {
    const prev = code.charCodeAt(i - 1)
    if (isDigit(prev)) i++
  }
  return i
}

function matchOperator(code, start, operators) {
  for (let i = 0; i < operators.length; i++) {
    const op = operators[i]
    if (code.startsWith(op, start)) return op.length
  }
  return 0
}

function scanIdentifier(code, start) {
  let i = start + 1
  while (i < code.length && isIdPart(code.charCodeAt(i))) i++
  return i
}

function scanJsTemplate(code, start) {
  const length = code.length
  let i = start + 1
  let depth = 0
  while (i < length) {
    const c = code.charCodeAt(i)
    if (c === 92) {
      i += 2
      continue
    }
    if (depth === 0) {
      if (c === 96) return i + 1
      if (c === 36 && code.charCodeAt(i + 1) === 123) {
        depth = 1
        i += 2
        continue
      }
      i++
      continue
    }
    if (c === 123) {
      depth++
      i++
      continue
    }
    if (c === 125) {
      depth--
      i++
      continue
    }
    if (c === 96) {
      i = scanJsTemplate(code, i)
      continue
    }
    if (c === 34 || c === 39) {
      i = scanQuoted(code, i, c, { multiline: false })
      continue
    }
    if (c === 47 && code.charCodeAt(i + 1) === 47) {
      i = scanLineComment(code, i)
      continue
    }
    if (c === 47 && code.charCodeAt(i + 1) === 42) {
      i = scanBlockComment(code, i, false)
      continue
    }
    i++
  }
  return length
}

function scanJsRegex(code, start) {
  const length = code.length
  let i = start + 1
  let inClass = false
  while (i < length) {
    const c = code.charCodeAt(i)
    if (c === 10 || c === 13) return -1
    if (c === 92) {
      i += 2
      continue
    }
    if (c === 91) {
      inClass = true
      i++
      continue
    }
    if (c === 93) {
      inClass = false
      i++
      continue
    }
    if (c === 47 && !inClass) {
      i++
      while (i < length && isAlpha(code.charCodeAt(i))) i++
      return i
    }
    i++
  }
  return -1
}

const JS_KEYWORDS = new Set([
  'as',
  'async',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'declare',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'from',
  'function',
  'get',
  'if',
  'implements',
  'import',
  'in',
  'instanceof',
  'interface',
  'let',
  'namespace',
  'new',
  'null',
  'of',
  'private',
  'protected',
  'public',
  'readonly',
  'return',
  'satisfies',
  'set',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'type',
  'typeof',
  'undefined',
  'var',
  'void',
  'while',
  'with',
  'yield',
  'abstract',
  'keyof',
  'infer',
  'is',
  'asserts',
  'out',
  'override',
])

const JS_TYPES = new Set([
  'any',
  'bigint',
  'boolean',
  'never',
  'number',
  'object',
  'string',
  'symbol',
  'unknown',
  'void',
  'Array',
  'Boolean',
  'Date',
  'Error',
  'Function',
  'Map',
  'Number',
  'Object',
  'Promise',
  'Record',
  'RegExp',
  'Set',
  'String',
  'Symbol',
  'WeakMap',
  'WeakSet',
  'JSON',
  'Math',
])

const JS_REGEX_AFTER = new Set([
  'return',
  'typeof',
  'case',
  'delete',
  'void',
  'throw',
  'new',
  'in',
  'of',
  'instanceof',
  'yield',
  'await',
  'else',
  'do',
])

const JS_OPERATORS = [
  '>>>=',
  '===',
  '!==',
  '>>>',
  '**=',
  '&&=',
  '||=',
  '??=',
  '<<=',
  '>>=',
  '...',
  '=>',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '??',
  '?.',
  '++',
  '--',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '**',
  '<<',
  '>>',
  '&=',
  '|=',
  '^=',
  '+',
  '-',
  '*',
  '/',
  '%',
  '=',
  '<',
  '>',
  '!',
  '&',
  '|',
  '^',
  '~',
  '?',
  ':',
]

function scanJs(code, out) {
  const length = code.length
  let i = 0
  let canRegex = true
  while (i < length) {
    const c = code.charCodeAt(i)
    if (isSpace(c)) {
      i++
      continue
    }
    if (c === 47) {
      const next = code.charCodeAt(i + 1)
      if (next === 47) {
        const end = scanLineComment(code, i)
        pushToken(out, TOKEN.comment, i, end)
        i = end
        continue
      }
      if (next === 42) {
        const end = scanBlockComment(code, i, false)
        pushToken(out, TOKEN.comment, i, end)
        i = end
        continue
      }
      if (canRegex) {
        const end = scanJsRegex(code, i)
        if (end > 0) {
          pushToken(out, TOKEN.string, i, end)
          i = end
          canRegex = false
          continue
        }
      }
    }
    if (c === 34 || c === 39) {
      const end = scanQuoted(code, i, c, { multiline: false })
      pushToken(out, TOKEN.string, i, end)
      i = end
      canRegex = false
      continue
    }
    if (c === 96) {
      const end = scanJsTemplate(code, i)
      pushToken(out, TOKEN.string, i, end)
      i = end
      canRegex = false
      continue
    }
    if (isDigit(c) || (c === 46 && isDigit(code.charCodeAt(i + 1)))) {
      const end = scanNumber(code, i)
      pushToken(out, TOKEN.number, i, end)
      i = end
      canRegex = false
      continue
    }
    if (isIdStart(c)) {
      const end = scanIdentifier(code, i)
      const word = code.slice(i, end)
      if (JS_KEYWORDS.has(word)) {
        pushToken(out, TOKEN.keyword, i, end)
        canRegex = JS_REGEX_AFTER.has(word)
      } else if (JS_TYPES.has(word) || (word.charCodeAt(0) >= 65 && word.charCodeAt(0) <= 90)) {
        pushToken(out, TOKEN.type, i, end)
        canRegex = false
      } else {
        canRegex = false
      }
      i = end
      continue
    }
    const opLength = matchOperator(code, i, JS_OPERATORS)
    if (opLength > 0) {
      pushToken(out, TOKEN.operator, i, i + opLength)
      const op = code.slice(i, i + opLength)
      canRegex = op !== '++' && op !== '--' && op !== '?.' && op !== ':'
      if (op === '+' || op === '-') canRegex = true
      i += opLength
      continue
    }
    if (c === 41 || c === 93 || c === 125) canRegex = false
    else if (c === 40 || c === 91 || c === 123 || c === 44 || c === 59 || c === 58) canRegex = true
    else if (c === 46) canRegex = false
    i++
  }
}

const RUST_KEYWORDS = new Set([
  'as',
  'async',
  'await',
  'break',
  'const',
  'continue',
  'crate',
  'dyn',
  'else',
  'enum',
  'extern',
  'false',
  'fn',
  'for',
  'if',
  'impl',
  'in',
  'let',
  'loop',
  'match',
  'mod',
  'move',
  'mut',
  'pub',
  'ref',
  'return',
  'self',
  'Self',
  'static',
  'struct',
  'super',
  'trait',
  'true',
  'type',
  'unsafe',
  'use',
  'where',
  'while',
  'yield',
  'macro_rules',
  'union',
  'raw',
  'gen',
])

const RUST_TYPES = new Set([
  'bool',
  'char',
  'str',
  'i8',
  'i16',
  'i32',
  'i64',
  'i128',
  'isize',
  'u8',
  'u16',
  'u32',
  'u64',
  'u128',
  'usize',
  'f32',
  'f64',
  'String',
  'Vec',
  'Option',
  'Result',
  'Box',
  'Rc',
  'Arc',
  'Cell',
  'RefCell',
  'HashMap',
  'HashSet',
  'BTreeMap',
])

const RUST_OPERATORS = [
  '<<=',
  '>>=',
  '..=',
  '...',
  '::',
  '->',
  '=>',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '<<',
  '>>',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '&=',
  '|=',
  '^=',
  '..',
  '+',
  '-',
  '*',
  '/',
  '%',
  '=',
  '<',
  '>',
  '!',
  '&',
  '|',
  '^',
  '~',
  '?',
  ':',
]

function scanRustRawString(code, start) {
  let i = start + 1
  let hashes = 0
  while (code.charCodeAt(i) === 35) {
    hashes++
    i++
  }
  if (code.charCodeAt(i) !== 34) return -1
  i++
  while (i < code.length) {
    if (code.charCodeAt(i) === 34) {
      let matched = 0
      while (matched < hashes && code.charCodeAt(i + 1 + matched) === 35) matched++
      if (matched === hashes) return i + 1 + hashes
    }
    i++
  }
  return code.length
}

function scanRust(code, out) {
  const length = code.length
  let i = 0
  while (i < length) {
    const c = code.charCodeAt(i)
    if (isSpace(c)) {
      i++
      continue
    }
    if (c === 47) {
      const next = code.charCodeAt(i + 1)
      if (next === 47) {
        const end = scanLineComment(code, i)
        pushToken(out, TOKEN.comment, i, end)
        i = end
        continue
      }
      if (next === 42) {
        const end = scanBlockComment(code, i, true)
        pushToken(out, TOKEN.comment, i, end)
        i = end
        continue
      }
    }
    if ((c === 114 || c === 98) && code.charCodeAt(i + 1) === 34) {
      if (c === 98) {
        const rawEnd = scanRustRawString(code, i + 1)
        if (rawEnd > 0) {
          const end = rawEnd
          pushToken(out, TOKEN.string, i, end)
          i = end
          continue
        }
      }
    }
    if (c === 114 && (code.charCodeAt(i + 1) === 35 || code.charCodeAt(i + 1) === 34)) {
      const rawEnd = scanRustRawString(code, i)
      if (rawEnd > 0) {
        pushToken(out, TOKEN.string, i, rawEnd)
        i = rawEnd
        continue
      }
    }
    if (c === 98 && (code.charCodeAt(i + 1) === 34 || code.charCodeAt(i + 1) === 39)) {
      const next = code.charCodeAt(i + 1)
      if (next === 34) {
        const end = scanQuoted(code, i + 1, 34, { multiline: true })
        pushToken(out, TOKEN.string, i, end)
        i = end
        continue
      }
    }
    if (c === 34) {
      const end = scanQuoted(code, i, 34, { multiline: true })
      pushToken(out, TOKEN.string, i, end)
      i = end
      continue
    }
    if (c === 39) {
      let j = i + 1
      if (code.charCodeAt(j) === 92) j += 2
      else j++
      if (code.charCodeAt(j) === 39) {
        pushToken(out, TOKEN.string, i, j + 1)
        i = j + 1
        continue
      }
      let k = i + 1
      while (k < length && code.charCodeAt(k) !== 39 && !isSpace(code.charCodeAt(k))) k++
      if (code.charCodeAt(k) === 39 && k - i <= 12) {
        pushToken(out, TOKEN.string, i, k + 1)
        i = k + 1
        continue
      }
      if (i + 1 < length && isIdStart(code.charCodeAt(i + 1))) {
        let end = i + 2
        while (end < length && isIdPart(code.charCodeAt(end))) end++
        pushToken(out, TOKEN.type, i, end)
        i = end
        continue
      }
      pushToken(out, TOKEN.operator, i, i + 1)
      i++
      continue
    }
    if (isDigit(c)) {
      const end = scanNumber(code, i)
      pushToken(out, TOKEN.number, i, end)
      i = end
      continue
    }
    if (isIdStart(c)) {
      const end = scanIdentifier(code, i)
      const word = code.slice(i, end)
      if (RUST_KEYWORDS.has(word)) pushToken(out, TOKEN.keyword, i, end)
      else if (RUST_TYPES.has(word) || (word.charCodeAt(0) >= 65 && word.charCodeAt(0) <= 90)) {
        pushToken(out, TOKEN.type, i, end)
      }
      i = end
      continue
    }
    const opLength = matchOperator(code, i, RUST_OPERATORS)
    if (opLength > 0) {
      pushToken(out, TOKEN.operator, i, i + opLength)
      i += opLength
      continue
    }
    i++
  }
}

const SQL_KEYWORDS = new Set(
  (
    'ADD ALL ALTER ANALYZE AND ANY AS ASC BETWEEN BY CASE CHECK COLUMN CONFLICT CONSTRAINT CREATE ' +
    'CROSS CURRENT DATABASE DEFAULT DELETE DESC DISTINCT DO DROP ELSE END ESCAPE EXCEPT EXISTS ' +
    'EXPLAIN FALSE FILTER FIRST FOLLOWING FOREIGN FROM FULL GROUP HAVING IF ILIKE IN INDEX INNER ' +
    'INSERT INTERSECT INTERVAL INTO IS JOIN KEY LAST LEFT LIKE LIMIT NATURAL NOT NULL NULLS OFFSET ' +
    'ON OR ORDER OUTER OVER PARTITION PRIMARY REFERENCES RETURNING RIGHT ROLLBACK ROW ROWS SELECT ' +
    'SET TABLE THEN TO TRUE UNION UNIQUE UPDATE USING VALUES VIEW WHEN WHERE WINDOW WITH WITHIN'
  ).split(' '),
)

const SQL_TYPES = new Set(
  (
    'BIGINT BIGSERIAL BINARY BIT BOOLEAN BOOL BYTEA CHAR CHARACTER DATE DATETIME DECIMAL DOUBLE ' +
    'FLOAT INT INTEGER INTERVAL JSON JSONB NUMERIC REAL SERIAL SMALLINT TEXT TIME TIMESTAMP UUID ' +
    'VARBINARY VARCHAR'
  ).split(' '),
)

const SQL_OPERATORS = [
  '<=>',
  '<>',
  '!=',
  '<=',
  '>=',
  '||',
  '::',
  ':=',
  '+',
  '-',
  '*',
  '/',
  '%',
  '=',
  '<',
  '>',
  '!',
  '|',
  '&',
  '^',
  '~',
]

function scanSqlDollarString(code, start) {
  const length = code.length
  let i = start + 1
  while (i < length && (isIdPart(code.charCodeAt(i)) || code.charCodeAt(i) === 95)) i++
  if (code.charCodeAt(i) !== 36) return -1
  const tag = code.slice(start, i + 1)
  const endIndex = code.indexOf(tag, i + 1)
  return endIndex === -1 ? length : endIndex + tag.length
}

function scanSql(code, out) {
  const length = code.length
  let i = 0
  while (i < length) {
    const c = code.charCodeAt(i)
    if (isSpace(c)) {
      i++
      continue
    }
    if (c === 45 && code.charCodeAt(i + 1) === 45) {
      const end = scanLineComment(code, i)
      pushToken(out, TOKEN.comment, i, end)
      i = end
      continue
    }
    if (c === 47 && code.charCodeAt(i + 1) === 42) {
      const end = scanBlockComment(code, i, false)
      pushToken(out, TOKEN.comment, i, end)
      i = end
      continue
    }
    if (c === 39) {
      const end = scanQuoted(code, i, 39, { multiline: true, doubleEscape: true })
      pushToken(out, TOKEN.string, i, end)
      i = end
      continue
    }
    if (c === 34) {
      const end = scanQuoted(code, i, 34, { multiline: true, doubleEscape: true })
      pushToken(out, TOKEN.type, i, end)
      i = end
      continue
    }
    if (c === 36) {
      const end = scanSqlDollarString(code, i)
      if (end > 0) {
        pushToken(out, TOKEN.string, i, end)
        i = end
        continue
      }
    }
    if (isDigit(c)) {
      const end = scanNumber(code, i)
      pushToken(out, TOKEN.number, i, end)
      i = end
      continue
    }
    if (isIdStart(c)) {
      const end = scanIdentifier(code, i)
      const word = code.slice(i, end)
      const upper = word.toUpperCase()
      if (SQL_KEYWORDS.has(upper)) pushToken(out, TOKEN.keyword, i, end)
      else if (SQL_TYPES.has(upper)) pushToken(out, TOKEN.type, i, end)
      i = end
      continue
    }
    const opLength = matchOperator(code, i, SQL_OPERATORS)
    if (opLength > 0) {
      pushToken(out, TOKEN.operator, i, i + opLength)
      i += opLength
      continue
    }
    i++
  }
}

const YAML_KEYWORDS = new Set(['true', 'false', 'null', 'yes', 'no', 'on', 'off', '~'])

function scanYaml(code, out) {
  const length = code.length
  let i = 0
  while (i < length) {
    const c = code.charCodeAt(i)
    if (isSpace(c)) {
      i++
      continue
    }
    if (c === 35) {
      const prev = i === 0 ? 32 : code.charCodeAt(i - 1)
      if (i === 0 || isSpace(prev)) {
        const end = scanLineComment(code, i)
        pushToken(out, TOKEN.comment, i, end)
        i = end
        continue
      }
    }
    if (c === 34 || c === 39) {
      const end = scanQuoted(code, i, c, { multiline: true, backslash: c === 34 })
      pushToken(out, TOKEN.string, i, end)
      i = end
      continue
    }
    if (c === 45 && code.charCodeAt(i + 1) === 45 && code.charCodeAt(i + 2) === 45) {
      pushToken(out, TOKEN.operator, i, i + 3)
      i += 3
      continue
    }
    if (c === 46 && code.charCodeAt(i + 1) === 46 && code.charCodeAt(i + 2) === 46) {
      pushToken(out, TOKEN.operator, i, i + 3)
      i += 3
      continue
    }
    if (c === 38 || c === 42 || c === 33) {
      if (i + 1 < length && isIdPart(code.charCodeAt(i + 1))) {
        const end = scanIdentifier(code, i + 1)
        pushToken(out, TOKEN.type, i, end)
        i = end
        continue
      }
    }
    if (c === 45 && isSpace(code.charCodeAt(i + 1))) {
      pushToken(out, TOKEN.operator, i, i + 1)
      i++
      continue
    }
    if (isDigit(c) || (c === 45 && isDigit(code.charCodeAt(i + 1)))) {
      const end = scanNumber(code, i)
      pushToken(out, TOKEN.number, i, end)
      i = end
      continue
    }
    if (isIdStart(c)) {
      const end = scanIdentifier(code, i)
      const word = code.slice(i, end)
      let look = end
      while (look < length && code.charCodeAt(look) === 32) look++
      if (code.charCodeAt(look) === 58) {
        pushToken(out, TOKEN.type, i, end)
      } else if (YAML_KEYWORDS.has(word.toLowerCase())) {
        pushToken(out, TOKEN.keyword, i, end)
      }
      i = end
      continue
    }
    if (c === 58 || c === 124 || c === 62 || c === 63) {
      pushToken(out, TOKEN.operator, i, i + 1)
      i++
      continue
    }
    i++
  }
}

const BASH_KEYWORDS = new Set([
  'if',
  'then',
  'else',
  'elif',
  'fi',
  'for',
  'while',
  'until',
  'do',
  'done',
  'case',
  'esac',
  'in',
  'function',
  'select',
  'time',
  'return',
  'exit',
  'break',
  'continue',
  'local',
  'export',
  'declare',
  'typeset',
  'readonly',
  'unset',
  'true',
  'false',
])

const BASH_BUILTINS = new Set([
  'alias',
  'bg',
  'cd',
  'command',
  'echo',
  'eval',
  'exec',
  'fg',
  'getopts',
  'hash',
  'jobs',
  'kill',
  'printf',
  'pwd',
  'read',
  'set',
  'shift',
  'source',
  'test',
  'trap',
  'type',
  'ulimit',
  'umask',
  'wait',
])

const BASH_OPERATORS = [
  '&&',
  '||',
  '>>',
  '<<',
  '==',
  '!=',
  '<=',
  '>=',
  '|&',
  ';;',
  '|',
  '&',
  '>',
  '<',
  '=',
  '!',
]

function scanBashString(code, start, quoteCode) {
  const length = code.length
  let i = start + 1
  while (i < length) {
    const c = code.charCodeAt(i)
    if (quoteCode === 39) {
      if (c === 39) return i + 1
      i++
      continue
    }
    if (c === 92) {
      i += 2
      continue
    }
    if (c === quoteCode) return i + 1
    i++
  }
  return length
}

function scanBashVariable(code, start) {
  const length = code.length
  let i = start + 1
  if (i >= length) return i
  const c = code.charCodeAt(i)
  if (c === 123) {
    let depth = 1
    i++
    while (i < length && depth > 0) {
      const cc = code.charCodeAt(i)
      if (cc === 123) depth++
      else if (cc === 125) depth--
      i++
    }
    return i
  }
  if (isIdStart(c) || isDigit(c) || c === 63 || c === 35 || c === 64 || c === 42 || c === 33) {
    i++
    while (i < length && isIdPart(code.charCodeAt(i))) i++
    return i
  }
  return start
}

function scanBash(code, out) {
  const length = code.length
  let i = 0
  while (i < length) {
    const c = code.charCodeAt(i)
    if (isSpace(c)) {
      i++
      continue
    }
    if (c === 35) {
      const prev = i === 0 ? 32 : code.charCodeAt(i - 1)
      if (i === 0 || isSpace(prev) || prev === 59 || prev === 124 || prev === 38) {
        const end = scanLineComment(code, i)
        pushToken(out, TOKEN.comment, i, end)
        i = end
        continue
      }
    }
    if (c === 39 || c === 34 || c === 96) {
      const end = scanBashString(code, i, c === 96 ? 34 : c)
      if (c === 96) {
        // 反引号命令替换按普通文本跳过，避免吞掉后续注释/字符串。
        i++
        continue
      }
      pushToken(out, TOKEN.string, i, end)
      i = end
      continue
    }
    if (c === 36) {
      const end = scanBashVariable(code, i)
      if (end > i) {
        pushToken(out, TOKEN.type, i, end)
        i = end
        continue
      }
    }
    if (isDigit(c)) {
      let end = i + 1
      while (end < length && isDigit(code.charCodeAt(end))) end++
      pushToken(out, TOKEN.number, i, end)
      i = end
      continue
    }
    if (isIdStart(c) && !isDigit(c)) {
      const end = scanIdentifier(code, i)
      const word = code.slice(i, end)
      if (BASH_KEYWORDS.has(word)) pushToken(out, TOKEN.keyword, i, end)
      else if (BASH_BUILTINS.has(word)) pushToken(out, TOKEN.type, i, end)
      i = end
      continue
    }
    const opLength = matchOperator(code, i, BASH_OPERATORS)
    if (opLength > 0) {
      pushToken(out, TOKEN.operator, i, i + opLength)
      i += opLength
      continue
    }
    i++
  }
}

const JSON_KEYWORDS = new Set(['true', 'false', 'null'])

function scanJson(code, out) {
  const length = code.length
  let i = 0
  while (i < length) {
    const c = code.charCodeAt(i)
    if (isSpace(c)) {
      i++
      continue
    }
    if (c === 47 && code.charCodeAt(i + 1) === 47) {
      const end = scanLineComment(code, i)
      pushToken(out, TOKEN.comment, i, end)
      i = end
      continue
    }
    if (c === 47 && code.charCodeAt(i + 1) === 42) {
      const end = scanBlockComment(code, i, false)
      pushToken(out, TOKEN.comment, i, end)
      i = end
      continue
    }
    if (c === 34) {
      const end = scanQuoted(code, i, 34, { multiline: false })
      pushToken(out, TOKEN.string, i, end)
      i = end
      continue
    }
    if (isDigit(c) || (c === 45 && isDigit(code.charCodeAt(i + 1)))) {
      const end = scanNumber(code, i)
      pushToken(out, TOKEN.number, i, end)
      i = end
      continue
    }
    if (isAlpha(c)) {
      const end = scanIdentifier(code, i)
      if (JSON_KEYWORDS.has(code.slice(i, end))) pushToken(out, TOKEN.keyword, i, end)
      i = end
      continue
    }
    i++
  }
}

export function normalizeLanguage(language) {
  const raw = String(language || '')
    .trim()
    .toLowerCase()
  if (raw === '') return 'plain'
  let name = raw.split(/[\s,;{}]+/)[0] || ''
  name = name.replace(/^language-/, '')
  if (
    name === 'ts' ||
    name === 'typescript' ||
    name === 'tsx' ||
    name === 'mts' ||
    name === 'cts'
  ) {
    return 'js'
  }
  if (
    name === 'js' ||
    name === 'javascript' ||
    name === 'jsx' ||
    name === 'mjs' ||
    name === 'cjs'
  ) {
    return 'js'
  }
  if (name === 'rs' || name === 'rust') return 'rust'
  if (
    name === 'sql' ||
    name === 'postgres' ||
    name === 'postgresql' ||
    name === 'mysql' ||
    name === 'sqlite' ||
    name === 'plsql'
  ) {
    return 'sql'
  }
  if (name === 'yaml' || name === 'yml') return 'yaml'
  if (name === 'sh' || name === 'bash' || name === 'shell' || name === 'zsh' || name === 'ksh') {
    return 'bash'
  }
  if (name === 'json' || name === 'jsonc' || name === 'json5') return 'json'
  return 'plain'
}

export function tokenizeCode(code, language) {
  if (typeof code !== 'string' || code.length === 0) return new Uint32Array(0)
  const family = normalizeLanguage(language)
  if (family === 'plain') return new Uint32Array(0)
  const raw = []
  if (family === 'js') scanJs(code, raw)
  else if (family === 'rust') scanRust(code, raw)
  else if (family === 'sql') scanSql(code, raw)
  else if (family === 'yaml') scanYaml(code, raw)
  else if (family === 'bash') scanBash(code, raw)
  else if (family === 'json') scanJson(code, raw)

  const length = code.length
  const clean = []
  let prevEnd = 0
  for (let i = 0; i < raw.length; i += 3) {
    const type = raw[i]
    const start = raw[i + 1]
    const end = raw[i + 2]
    if (type < 1 || type > 6) continue
    if (start < prevEnd || end <= start || end > length) continue
    clean.push(type, start, end)
    prevEnd = end
  }
  return new Uint32Array(clean)
}

if (typeof self !== 'undefined') {
  self.onmessage = (event) => {
    const message = event.data
    if (!message || message.type !== 'tokenize') return
    const code = typeof message.code === 'string' ? message.code : ''
    const tokens = tokenizeCode(code, message.language)
    self.postMessage({ blockId: message.blockId, version: message.version, tokens }, [
      tokens.buffer,
    ])
  }
}
