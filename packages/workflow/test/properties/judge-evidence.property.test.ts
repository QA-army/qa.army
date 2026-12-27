// Bugs where a correct page failed because the judge was not shown what the check was about.
import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { visionFor } from '../../e2e/web/lib/agent.ts';
import { linkParams, shownAddress } from '../../e2e/web/lib/link-targets.ts';

const segment = fc.stringMatching(/^[a-z][a-z0-9-]{0,11}$/);
const path = fc.array(segment, { minLength: 1, maxLength: 3 }).map((parts) => `/${parts.join('/')}`);
const word = fc.stringMatching(/^[A-Z][a-z]{2,9}$/);
const sees = (title: string) => visionFor({ type: 'assert', title });

test('865ebdc: a check that names the open page by its path always gets the address', () => {
  const claim = fc.constantFrom(
    (p: string) => `Verify the current page is ${p}`,
    (p: string) => `The browser navigates to ${p}`,
    (p: string) => `The visitor is redirected to "${p}"`,
    (p: string) => `The ${p} page is open`,
  );
  fc.assert(fc.property(claim, path, (say, p) => assert.equal(sees(say(p)), true)));
});

test('865ebdc: a path that is only text on the page is still judged from the screenshot', () => {
  fc.assert(fc.property(path, (p) => assert.equal(sees(`The code block shows ${p}`), 'only')));
});

test('857e7b6: "the page at /path" and "same preview origin" checks always get the address', () => {
  const claim = fc.constantFrom(
    (p: string, w: string) => `The ${w} page at ${p} is visible`,
    (p: string) => `The ${p} page shows a heading`,
    (_: string, w: string) => `The ${w} heading is on the same preview origin`,
  );
  fc.assert(fc.property(claim, path, word, (say, p, w) => assert.equal(sees(say(p, w)), true)));
});

const readsPageForList = (minLength: number) =>
  fc.assert(
    fc.property(fc.uniqueArray(word, { minLength, maxLength: 7 }), fc.constantFrom('and', 'or'), (names, joiner) => {
      assert.equal(sees(`The page lists ${names.slice(0, -1).join(', ')} ${joiner} ${names.at(-1)}`), true);
    }),
  );

test('258b6ab: a check that lists four or more things always reads the page', () => readsPageForList(4));

test('258b6ab: a check that lists exactly three things reads the page too', { todo: 'SET_CLAIM_RE needs two commas, so "A, B and C" is still judged from one screenshot' }, () =>
  readsPageForList(3));

test('0b43f72: a link target keeps what the check names and never shows a query value it does not', () => {
  const secret = fc.stringMatching(/^[A-Z0-9]{16,24}$/);
  fc.assert(
    fc.property(segment, path, segment, secret, secret, (host, p, key, named, hidden) => {
      const href = `https://${host}.example${p}?${key}=${named}&token=${hidden}#${hidden}`;
      const check = `The button links to ${p} with ${key} set to ${named}`;
      const shown = shownAddress(href, check);
      assert.ok(shown.startsWith(`https://${host}.example${p}?${key}=${named}`), shown);
      if (named !== hidden) assert.ok(!shown.includes(hidden), shown);
    }),
  );
});

test('0b43f72: a link the check quotes is always handed to the judge, however many links the page has', () => {
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 400 }), fc.integer({ min: 0, max: 400 }), (before, after) => {
      const filler = (n: number) => Array.from({ length: n }, (_, i) => ({ text: `#${i}`, section: '', href: 'https://a.example/x' }));
      const links = [...filler(before), { text: 'Email sales', section: '', href: 'mailto:sales@a.example' }, ...filler(after)];
      const { linksOnPage } = linkParams(links, 'The "Email sales" button is an email link') as {
        linksOnPage: { links: { text: string }[]; notListed?: number };
      };
      assert.ok(linksOnPage.links.some((link) => link.text === 'Email sales'));
      assert.equal(linksOnPage.links.length + (linksOnPage.notListed ?? 0), links.length);
    }),
  );
});
