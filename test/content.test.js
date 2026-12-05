import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { compile, renderPage } from '../build.js';

const dom = new JSDOM('<main></main>', { url: 'https://example.com/philosophies/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
const { renderContent, refreshPhilosophies } = await import('../browser.js');
const baseline = JSON.parse(await readFile(new URL('../content.json', import.meta.url), 'utf8'));

test('published philosophies include all accepted sections and resolve every internal link', async () => {
  const markdown = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  const content = await compile(markdown);
  assert.deepEqual(content, baseline);
  const page = new JSDOM(content.html).window.document;
  assert.equal(page.querySelectorAll('h2').length, 4);
  assert.equal(page.querySelectorAll('h3').length, 5);
  assert.ok(page.getElementById('1-dont-be-greedy-dont-be-evil'));
  for (const link of page.querySelectorAll('a[href^="#"]')) assert.ok(page.getElementById(link.hash.slice(1)), link.hash);
  assert.doesNotMatch(content.html, /Additional principles to discuss|Review sequence/);
});

test('website build writes the complete static fallback into the page template', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'nwf-render-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const template = join(directory, 'template.html');
  const destination = join(directory, 'public', 'philosophies', 'index.html');
  await writeFile(template, '<main>{{PHILOSOPHIES}}</main>\n');

  await renderPage(template, destination);

  assert.equal(await readFile(destination, 'utf8'), `<main>${baseline.html}</main>\n`);
});

test('website build preserves literal dollar sequences in compiled HTML', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'nwf-render-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const template = join(directory, 'template.html');
  const destination = join(directory, 'index.html');
  const contentPath = join(directory, 'content.json');
  const html = "<p>$& $$ $` $'</p>\n";
  await writeFile(template, '<main>{{PHILOSOPHIES}}</main>\n');
  await writeFile(contentPath, JSON.stringify({ ...baseline, html }));

  await renderPage(template, destination, contentPath);

  assert.equal(await readFile(destination, 'utf8'), `<main>${html}</main>\n`);
});

test('compiler refuses executable markup and unsafe links', async () => {
  for (const input of ['# Title\n\n## Section\n\n<script>alert(1)</script>', '# Title\n\n## Section\n\n[bad](javascript:alert(1))']) {
    await assert.rejects(compile(input));
  }
});

test('runtime strips executable and tracking markup from remote content', () => {
  const element = document.createElement('article');
  renderContent(element, { ...baseline, html: '<h1>Title</h1><h2>Section</h2><script>alert(1)</script><img src="https://tracker.example"><a href="javascript:alert(1)" onclick="alert(1)">Bad</a><p>Safe</p>' });
  assert.equal(element.querySelector('script,img,[onclick],[href]'), null);
  assert.match(element.textContent, /Safe/);
});

test('refresh applies updated content and failures preserve the full static document', async () => {
  const element = document.createElement('article');
  renderContent(element, baseline);
  let failures = 0;
  await refreshPhilosophies(element, { fetcher: async () => { throw new Error('offline'); }, onError: () => failures++ });
  assert.equal(failures, 1);
  assert.match(element.textContent, /Every line\. Every word\./);
  const changed = { ...baseline, sha256: 'f'.repeat(64), html: '<h1>Title</h1><h2>Updated principle</h2>' };
  await refreshPhilosophies(element, { fetcher: async () => new Response(JSON.stringify(changed)) });
  assert.match(element.textContent, /Updated principle/);
  await refreshPhilosophies(element, { fetcher: async () => new Response('{broken') });
  assert.match(element.textContent, /Updated principle/);
});

test('refresh preserves the rendered document when a newer document is incomplete', async () => {
  const element = document.createElement('article');
  renderContent(element, baseline);
  const rendered = element.innerHTML;
  let failures = 0;
  const incomplete = { ...baseline, sha256: 'f'.repeat(64), html: '<h1>Title without sections</h1>' };

  await refreshPhilosophies(element, {
    fetcher: async () => Response.json(incomplete),
    onError: () => failures++,
  });

  assert.equal(element.innerHTML, rendered);
  assert.equal(element.dataset.revision, baseline.sha256);
  assert.equal(failures, 1);
});
