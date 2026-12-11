import { describe, expect, it } from 'vitest'
import { strings } from '../src/strings/en'

describe('strings', () => {
  it('names the app', () => {
    expect(strings.appName).toBe('Clearroom')
  })
})
