import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { HISTORY_LIMIT } from '../dist/storage.js'

// The blog and the /useless-ai landing page are static files in dist/ without
// scripts (docs/blog.md). These tests keep their addresses, metadata and links
// working on Vercel (vercel.json) and on the local server (dev.mjs).

const SITE_ORIGIN = 'https://unemployedgpt.com'
const distFolder = new URL('../dist/', import.meta.url)
const vercelConfig =
  JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'))
const sitemap = readFileSync(new URL('sitemap.xml', distFolder), 'utf8')
const robots = readFileSync(new URL('robots.txt', distFolder), 'utf8')

const sitemapUrls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1])
const sitemapPaths = sitemapUrls.map(url => url.slice(SITE_ORIGIN.length))
// Every page of the sitemap except the app itself, which has its own tests.
const staticPagePaths = sitemapPaths.filter(path => path !== '/')
const blogPostFiles = readdirSync(new URL('blog/', distFolder))
  .filter(name => name.endsWith('.html') && name !== 'index.html')

// The dist/ file Vercel serves for an address, following vercel.json.
function fileForPath(path) {
  const exactRule = vercelConfig.rewrites.find(rule => rule.source === path)
  if (exactRule) return exactRule.destination
  // A post also answers with a trailing slash, which links often gain when shared.
  const [, postSlug, trailingSlash] = path.match(/^\/blog\/([a-z0-9-]+)(\/?)$/) ?? []
  const postSource = trailingSlash ? '/blog/:slug/' : '/blog/:slug'
  const postRule = vercelConfig.rewrites.find(rule => rule.source === postSource)
  if (postSlug && postRule) return postRule.destination.replace(':slug', postSlug)
  return null
}

function readPage(path) {
  return readFileSync(new URL('.' + fileForPath(path), distFolder), 'utf8')
}

function metaContent(page, attribute, name) {
  const pattern = new RegExp(`<meta ${attribute}="${name}" content="([^"]*)">`)
  return page.match(pattern)?.[1] ?? null
}

// The addresses of the page's links (<a href>), not of <link> tags.
function linksIn(page) {
  return [...page.matchAll(/<a [^>]*href="([^"]+)"/g)]
    .map(match => match[1].replaceAll('&amp;', '&'))
}

// A port nothing listens on right now.
function findFreePort() {
  return new Promise(resolve => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

// Starts the local server and resolves with its address once it listens.
async function startDevServer() {
  const port = await findFreePort()
  const server = spawn(process.execPath, ['dev.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: { PATH: process.env.PATH, PORT: String(port) }
  })
  return new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => {
      const address = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
      if (address) resolve({ server, address })
    })
    server.on('exit', code => reject(Error('dev server exited with ' + code)))
  })
}

describe('blog and landing pages', () => {
  test('the sitemap lists the blog, every post and the landing page', () => {
    assert.ok(sitemapUrls.every(url => url.startsWith(SITE_ORIGIN + '/')))
    assert.ok(sitemapPaths.includes('/blog/'))
    assert.ok(sitemapPaths.includes('/useless-ai'))
    for (const fileName of blogPostFiles) {
      const path = '/blog/' + fileName.replace(/\.html$/, '')
      assert.ok(sitemapPaths.includes(path), path + ' is missing from the sitemap')
    }
  })

  test('robots.txt allows the pages and names the sitemap', () => {
    assert.match(robots, /^User-agent: \*$/m)
    assert.match(robots, new RegExp(`^Sitemap: ${SITE_ORIGIN}/sitemap\\.xml$`, 'm'))
    for (const path of staticPagePaths) {
      const blockingRule = robots.split('\n')
        .filter(line => line.startsWith('Disallow: '))
        .map(line => line.slice('Disallow: '.length))
        .find(prefix => prefix && path.startsWith(prefix))
      assert.equal(blockingRule, undefined, path)
    }
  })

  test('Vercel serves every page from an existing file', () => {
    const postPathsWithSlash = staticPagePaths
      .filter(path => /^\/blog\/[a-z0-9-]+$/.test(path))
      .map(path => path + '/')
    for (const path of [...staticPagePaths, '/blog', ...postPathsWithSlash]) {
      const file = fileForPath(path)
      assert.ok(file, 'no rewrite for ' + path)
      assert.ok(existsSync(new URL('.' + file, distFolder)), file)
    }
  })

  test('every page has its own title, description, canonical and preview', () => {
    const titles = new Set()
    for (const path of staticPagePaths) {
      const page = readPage(path)
      const title = page.match(/<title>([^<]+)<\/title>/)?.[1]
      assert.ok(title, path)
      titles.add(title)
      assert.ok(metaContent(page, 'name', 'description'), path)
      const canonical = page.match(/<link rel="canonical" href="([^"]+)">/)?.[1]
      assert.equal(canonical, SITE_ORIGIN + path)
      assert.equal(metaContent(page, 'property', 'og:url'), canonical)
      assert.ok(metaContent(page, 'property', 'og:title'), path)
      assert.ok(metaContent(page, 'property', 'og:description'), path)
      assert.equal(metaContent(page, 'property', 'og:image'), SITE_ORIGIN + '/og.png')
      assert.equal(metaContent(page, 'name', 'twitter:card'), 'summary_large_image')
    }
    assert.equal(titles.size, staticPagePaths.length, 'two pages share a title')
    assert.ok(existsSync(new URL('og.png', distFolder)))
  })

  test('the pages run no code and never use the network', () => {
    for (const path of staticPagePaths) {
      const page = readPage(path)
      const scripts = [...page.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)]
      for (const [, attributes, body] of scripts) {
        assert.equal(attributes, ' type="application/ld+json"', path)
        assert.doesNotThrow(() => JSON.parse(body), path)
      }
    }
  })

  test('internal links lead to pages that exist', () => {
    for (const path of staticPagePaths) {
      const internalLinks = linksIn(readPage(path)).filter(link => link.startsWith('/'))
      for (const link of internalLinks) {
        const file = fileForPath(link)
        assert.ok(file, `${path} links to ${link}, which has no page`)
        assert.ok(existsSync(new URL('.' + file, distFolder)), file)
      }
    }
  })

  // /owner groups visitors by their first utm_source, so each page names itself.
  // A share link (/s/...) would count toward the viral coefficient, so never.
  test('links to the app carry a page-specific source and no share link', () => {
    for (const path of staticPagePaths) {
      const appLinks = linksIn(readPage(path))
        .filter(link => link.startsWith(SITE_ORIGIN + '/'))
        .filter(link => !link.startsWith(SITE_ORIGIN + '/blog'))
      assert.ok(appLinks.length > 0, path + ' has no link to the app')
      for (const link of appLinks) {
        const url = new URL(link)
        assert.equal(url.pathname, '/', link)
        const source = url.searchParams.get('utm_source') ?? ''
        const campaign = url.searchParams.get('utm_campaign') ?? ''
        assert.match(source, /^(blog|seo)_[a-z0-9_]+$/, link)
        assert.match(campaign, /^[a-z0-9._-]{1,64}$/, link)
      }
      const shareLinks = linksIn(readPage(path)).filter(link => link.includes('/s/'))
      assert.deepEqual(shareLinks, [], path)
    }
  })

  test('the landing page states the saved-chat limit of the code', () => {
    const page = readPage('/useless-ai')
    assert.ok(page.includes(`your last ${HISTORY_LIMIT} chats are saved`))
  })

  test('the local server serves every page, robots.txt and the sitemap', async () => {
    const { server, address } = await startDevServer()
    try {
      const postPathsWithSlash = staticPagePaths
        .filter(path => /^\/blog\/[a-z0-9-]+$/.test(path))
        .map(path => path + '/')
      for (const path of [...staticPagePaths, '/blog', ...postPathsWithSlash]) {
        const response = await fetch(address + path)
        assert.equal(response.status, 200, path)
        assert.match(response.headers.get('content-type'), /^text\/html/)
        assert.equal(await response.text(), readPage(path))
      }
      const robotsResponse = await fetch(address + '/robots.txt')
      assert.match(robotsResponse.headers.get('content-type'), /^text\/plain/)
      assert.equal(await robotsResponse.text(), robots)
      const sitemapResponse = await fetch(address + '/sitemap.xml')
      assert.match(sitemapResponse.headers.get('content-type'), /^application\/xml/)
      assert.equal(await sitemapResponse.text(), sitemap)
    } finally {
      server.kill()
    }
  })
})

// Campaign links point at the app, so its preview is what Reddit, X and
// Product Hunt show. The tags sit in the static HTML, before any script runs.
describe('home page link preview', () => {
  const indexHtml = readFileSync(new URL('index.html', distFolder), 'utf8')

  test('it has a description, a canonical address and an image preview', () => {
    assert.ok(metaContent(indexHtml, 'name', 'description'))
    const canonical = indexHtml.match(/<link rel="canonical" href="([^"]+)">/)?.[1]
    assert.equal(canonical, SITE_ORIGIN + '/')
    assert.equal(metaContent(indexHtml, 'property', 'og:url'), SITE_ORIGIN + '/')
    assert.equal(metaContent(indexHtml, 'property', 'og:image'), SITE_ORIGIN + '/og.png')
    assert.equal(metaContent(indexHtml, 'name', 'twitter:card'), 'summary_large_image')
  })
})
