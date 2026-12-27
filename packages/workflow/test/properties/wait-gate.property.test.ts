// Bugs where a page that was being looked down was judged as if someone had left it that way.
import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { type Judgment, WaitGate } from '../../e2e/web/lib/wait-gate.ts';

type Generated = Awaited<ReturnType<WaitGate['through']>>;
const answer = (verdict: Judgment['verdict'], explanation: string) =>
  ({ content: [{ type: 'text', text: JSON.stringify({ protocolVersion: 'agent-judgment-2', verdict, explanation }) }], finishReason: { unified: 'stop' }, usage: {}, warnings: [] }) as unknown as Generated;
const said = (result: Generated) => JSON.parse((result.content[0] as { text: string }).text) as Judgment;

/** A page whose picture tells its content and whether it is scrolled, and a judge that passes odd contents. */
class Page {
  content = 0;
  scrolled = false;
  judged: string[] = [];
  gate = new WaitGate(async () => this.picture());
  picture = (): Uint8Array => Buffer.from(`${this.content}${this.scrolled ? ' scrolled' : ''}`);
  /** The wait asks its judge about the page as it is now. */
  ask = async (): Promise<Judgment> => {
    const own = this.picture();
    return said(await this.gate.through(async (png) => {
      const seen = Buffer.from(png ?? own).toString();
      this.judged.push(seen);
      return answer(Number.parseInt(seen, 10) % 2 === 1 ? 'holds' : 'inconclusive', seen);
    }, own, undefined));
  };
}

const step = fc.record({ content: fc.nat(3), look: fc.boolean(), asked: fc.nat(3), changes: fc.option(fc.nat(3)) });

test('d59b296: the judge is only ever shown the page unscrolled, and answers for the page as it is', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 10 }), async (steps) => {
      const page = new Page();
      for (const { content, look, asked, changes } of steps) {
        page.content = content;
        let answers: Promise<Judgment>[] = [];
        if (look) {
          await page.gate.whileScrolled(async (seen) => {
            page.scrolled = true;
            answers = Array.from({ length: asked + 1 }, () => page.ask());
            await seen();
            if (changes !== null) page.content = changes;
            page.scrolled = false;
          }, new AbortController().signal);
        } else answers = [page.ask()];
        for (const { verdict, explanation } of await Promise.all(answers)) {
          assert.equal(explanation, String(page.content));
          assert.equal(verdict, page.content % 2 === 1 ? 'holds' : 'inconclusive');
        }
      }
      assert.deepEqual(page.judged.filter((p) => p.includes('scrolled')), []);
    }),
  );
});

test('d59b296: the judge is not asked again about the very picture it just judged', async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(fc.nat(2), { minLength: 1, maxLength: 20 }), async (contents) => {
      const page = new Page();
      for (const content of contents) {
        page.content = content;
        assert.equal((await page.ask()).explanation, String(content));
      }
      assert.deepEqual(page.judged, contents.filter((c, i) => c !== contents[i - 1]).map(String));
    }),
  );
});

test('d59b296: a look passes the check only while the page is the one it saw, and the page moved to say so is never judged', async () => {
  await fc.assert(
    fc.asyncProperty(fc.nat(4), fc.option(fc.nat(4)), async (content, later) => {
      const page = new Page();
      page.content = content;
      let answered: Promise<Judgment> | undefined;
      await page.gate.pass('The look saw it', async () => page.content === content, async (told) => {
        page.scrolled = true;
        if (later !== null) page.content = later;
        answered = page.ask();
        await told;
        page.scrolled = false;
      });
      const { verdict, explanation } = await answered!;
      if (page.content === content) assert.deepEqual([verdict, explanation], ['holds', 'The look saw it']);
      else assert.deepEqual([verdict, explanation], [page.content % 2 === 1 ? 'holds' : 'inconclusive', String(page.content)]);
      assert.equal((await page.gate.passed()) !== null, page.content === content);
      assert.deepEqual(page.judged.filter((p) => p.includes('scrolled')), []);
    }),
  );
});
