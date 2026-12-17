import { parseEnv } from 'node:util'
import { jsonFile } from './emit.ts'
import type { Generator } from './types.ts'

// The server loads its `.env` with `node --env-file-if-exists=.env`, whose parser is `util.parseEnv`. The host's real file
// holds PEM keys that `keys:generate` writes as `KEY="-----BEGIN ...\n..."`, so the .NET loader has to read the same
// syntax the same way or it would boot with a key that is one line too long. Each case below is run through Node's own
// parser and the result recorded; the .NET tests replay the text and require the same dictionary.

const CASES: readonly (readonly [string, string])[] = [
  ['plain', 'A=1\nB=two\n'],
  ['no trailing newline', 'A=1'],
  ['blank lines and comments', '# a comment\n\nA=1\n   # indented comment\nB=2\n'],
  ['export prefix', 'export A=1\nexport   B=two\n'],
  ['spaces around the equals sign', 'A = 1\nB =two\nC= three\n'],
  ['surrounding whitespace is trimmed', '  A=1  \n\tB=\t2\t\n'],
  ['empty value', 'A=\nB=""\nC=\'\'\n'],
  ['key without a value or an equals sign', 'A\nB=1\n'],
  ['double quotes', 'A="hello world"\n'],
  ['single quotes', "A='hello world'\n"],
  ['backticks', 'A=`hello world`\n'],
  ['a backslash-n in double quotes becomes a newline', 'A="line1\\nline2"\n'],
  ['a backslash-n in single quotes stays as written', "A='line1\\nline2'\n"],
  ['a backslash-n unquoted stays as written', 'A=line1\\nline2\n'],
  ['a PEM key as keys:generate writes it', 'JWT_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\\nMC4CAQAwBQYDK2VwBCIEIAbc\\n-----END PRIVATE KEY-----"\n'],
  ['a quoted value spanning several lines', 'A="line1\nline2\nline3"\nB=after\n'],
  ['a hash inside quotes is data', 'A="a # not a comment"\nB=\'b # not a comment\'\n'],
  ['an inline comment after an unquoted value', 'A=value # comment\nB=other\n'],
  ['an inline comment after a quoted value', 'A="value" # comment\n'],
  ['a hash with no space before it', 'A=value#notacomment\n'],
  ['an equals sign inside the value', 'A=postgres://u:p@h/db?x=y\n'],
  ['a quote inside an unquoted value', 'A=it\'s fine\nB=say "hi"\n'],
  ['an unterminated double quote', 'A="never closed\nB=2\n'],
  ['an unterminated single quote', "A='never closed\nB=2\n"],
  ['a later duplicate wins', 'A=1\nA=2\n'],
  ['carriage returns', 'A=1\r\nB=2\r\n'],
  ['carriage returns inside a multi-line quote', 'A="x\r\ny"\r\nB=2\r\n'],
  ['a quoted value with outer spaces is kept', 'A="  padded  "\n'],
  ['mixed quotes', 'A="it\'s"\nB=\'say "hi"\'\n'],
  ['a key with a dot or a dash', 'A.B=1\nC-D=2\n'],
  ['lower-case and numeric keys', 'abc=1\n9x=2\n'],
  ['bare carriage returns as line ends', 'A=1\rB=2\r'],
  ['an empty key before the equals sign', '=value\nB=2\n'],
  ['export alone', 'export\nexport A\nB=2\n'],
  ['a unicode value', 'A=café ☃\n'],
  ['a trailing backslash', 'A=value\\\nB=2\n'],
  ['an escaped quote inside double quotes', 'A="say \\"hi\\""\n'],
  ['nothing at all', ''],
  ['only comments', '# one\n# two\n'],
]

export const envFile: Generator = {
  name: 'env-file',
  generate: () => [
    jsonFile('contracts-generated/vectors/env-file.json', {
      source: 'node:util parseEnv, the parser behind `node --env-file-if-exists=.env`',
      cases: CASES.map(([name, text]) => ({ name, input: { text }, output: parseEnv(text) })),
    }),
  ],
}
