/** What has to hold once Control runs in a container and can be reached. scripts/check_image.sh tries the image itself. */
import { describe, expect, it } from 'vitest'
import { readConfig } from '../../src/server/config.ts'
import { server } from './helpers.ts'

const settings = {
  CONTROL_PART: 'app', CONTROL_ORIGIN: 'https://control.example.test', CONTROL_DATABASE_URL: 'postgresql://control_app@db.example.test/control?sslmode=verify-full',
  CONTROL_KEY_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'), CONTROL_TRUSTED_PROXIES: '1',
}

describe('search engines', () => {
  it('are told to stay out, on every answer', async () => {
    const { stranger } = await server()
    const browser = stranger()
    const robots = await browser.get('/robots.txt')
    expect(robots.status).toBe(200)
    expect(robots.body).toBe('User-agent: *\nDisallow: /\n')
    for (const answer of [robots, await browser.get('/api/health'), await browser.get('/api/nodes'), await browser.get('/api/nothing'), await browser.post('/api/nothing', {}, { origin: 'https://elsewhere.test' })]) {
      expect(answer.headers.get('x-robots-tag')).toBe('noindex')
    }
  })
})

describe('settings in a container', () => {
  it('takes the port from PORT, unless CONTROL_PORT says one', () => {
    expect(readConfig({ ...settings, PORT: '8080' }).port).toBe(8080)
    expect(readConfig({ ...settings, PORT: '8080', CONTROL_PORT: '9000' }).port).toBe(9000)
    expect(readConfig(settings).port).toBe(4301)
  })

  it('never switches development on in the built image', () => {
    const dev = { ...settings, CONTROL_ORIGIN: 'http://localhost:4300', CONTROL_DEV: '1' }
    expect(readConfig(dev).dev).toBe(true)
    expect(() => readConfig({ ...dev, NODE_ENV: 'production' })).toThrow(/CONTROL_DEV/)
  })
})
