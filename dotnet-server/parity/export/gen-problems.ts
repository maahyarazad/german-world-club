import { PROBLEMS } from '../../../packages/contracts/src/errors.ts'
import { jsonFile } from './emit.ts'
import type { Generator } from './types.ts'

// The ONLY output is contracts-generated/problems.json. There is no generated C# file on purpose: the .NET problem
// catalogue is the owner-supplied class that task T024 copies, and ProblemCatalogueTests (T023) compares it with
// this file entry by entry. A generated catalogue would make the comparison compare a file with itself.
export const problems: Generator = {
  name: 'problems',
  generate: () => [
    jsonFile(
      'contracts-generated/problems.json',
      Object.entries(PROBLEMS).map(([key, p]) => ({ key, type: p.type, title: p.title, status: p.status })),
    ),
  ],
}
