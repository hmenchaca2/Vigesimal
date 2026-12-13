#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { analyze, parseJson } from '../dist/index.mjs'

const args = process.argv.slice(2)
if (args.includes('--help') || args.length === 0) {
  console.log('Usage: vigesimal analyze <file.json|-> [--json] [--tokenizer o200k_base|cl100k_base] [--codes field|short]\nReads locally. No network requests or telemetry. Install js-tiktoken for tokenizer counts.')
} else {
  try {
    const positional = []
    let tokenizer
    let machine = false
    let codes
    for (let i = 0; i < args.length; i++) {
      if (!args[i].startsWith('--')) positional.push(args[i])
      else if (args[i] === '--json') machine = true
      else if (args[i] === '--tokenizer' && ['o200k_base', 'cl100k_base'].includes(args[i + 1])) tokenizer = args[++i]
      else if (args[i] === '--codes' && ['field', 'short'].includes(args[i + 1])) codes = args[++i]
      else throw new Error(`Unknown or invalid option: ${args[i]}`)
    }
    const [command, file] = positional
    if (command !== 'analyze' || positional.length !== 2) throw new Error('Expected: analyze <file.json|->')
    const options = codes ? { codes } : {}
    if (tokenizer) {
      let module
      try { module = await import('js-tiktoken') }
      catch { throw new Error('Tokenizer unavailable. Install js-tiktoken next to vigesimal, or omit --tokenizer for estimates.') }
      const encoder = module.getEncoding(tokenizer)
      options.est = text => encoder.encode(text, [], []).length
      options.tokenizer = tokenizer
    }
    // Some Windows tools write a byte-order mark, which JSON.parse rejects.
    const text = readFileSync(file === '-' ? 0 : file, 'utf8').replace(/^\uFEFF/, '')
    const result = analyze(parseJson(text), options)
    if (machine) console.log(JSON.stringify(result, null, 2))
    else {
      console.log(`Selected: ${result.format}\nCounter: ${result.tokenizer}${result.estimated ? ' (estimate)' : ''}\nCompact JSON: ${result.inputTokens} tokens\nVigesimal: ${result.vigesimalTokens ?? 'unsupported'} tokens\nSelected savings: ${(result.reduction * 100).toFixed(1)}%\nRound-trip: ${result.roundTrip ? 'verified' : 'not verified / unsupported'}`)
      for (const warning of result.warnings) console.log(`Note: ${warning}`)
    }
  } catch (error) {
    console.error(`vigesimal: ${error.message}`)
    process.exitCode = 1
  }
}
