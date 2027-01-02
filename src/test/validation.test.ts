import { describe, it, expect } from 'vitest'
import { sanitizeCategoryName, sanitizeDescription } from '../lib/validation'

describe('cleaning what the user types', () => {
  describe('sanitizeDescription', () => {
    it('removes HTML tags', () => {
      expect(sanitizeDescription('<b>Test</b>')).toBe('bTest/b')
    })

    it('trims whitespace', () => {
      expect(sanitizeDescription('  Test  ')).toBe('Test')
    })

    it('truncates to 200 characters', () => {
      const longDescription = 'A'.repeat(250)
      expect(sanitizeDescription(longDescription)).toBe('A'.repeat(200))
    })

    it('returns empty string for empty input', () => {
      expect(sanitizeDescription('')).toBe('')
    })
  })

  describe('sanitizeCategoryName', () => {
    it('removes HTML tags', () => {
      expect(sanitizeCategoryName('<b>Test</b>')).toBe('bTest/b')
    })

    it('trims whitespace', () => {
      expect(sanitizeCategoryName('  Test  ')).toBe('Test')
    })

    it('truncates to 50 characters', () => {
      const longName = 'A'.repeat(60)
      expect(sanitizeCategoryName(longName)).toBe('A'.repeat(50))
    })

    it('returns empty string for empty input', () => {
      expect(sanitizeCategoryName('')).toBe('')
    })
  })
})
