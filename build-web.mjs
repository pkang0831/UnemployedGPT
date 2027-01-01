import { cpSync } from 'node:fs'

// The client already checks /api/status at startup and supports local fallback.
cpSync('dist', 'web-dist', { recursive: true })
