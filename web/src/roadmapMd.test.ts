import { describe, expect, it } from 'vitest';
import { parseRoadmap, roadmapStats } from './roadmapMd';

const MD = `# Test roadmap

Intro paragraph here.

## Alpha

- [ ] **Do a thing.** With *detail* and \`code\`.
- [x] **Done thing.** **Shipped v0.7.5**
  - sub-bullet one
  - sub-bullet two

### Beta group

- [ ] Beta item

**Pseudo head** — with tail text

- [ ] Under pseudo

| Key | Tool |
|-----|------|
| A | Select |
| B | Blade |

## Gamma

- [ ] Gamma item
`;

describe('parseRoadmap', () => {
  const doc = parseRoadmap(MD);

  it('reads the title', () => expect(doc.title).toBe('Test roadmap'));

  it('splits sections on ## only', () => {
    expect(doc.sections.map(s => s.title)).toEqual(['Alpha', 'Gamma']);
  });
});

describe('groups and items', () => {
  const doc = parseRoadmap(MD);
  const alpha = doc.sections[0];

  it('### stays inside the parent section', () => {
    expect(doc.sections).toHaveLength(2);
    expect(alpha.title).toBe('Alpha');
    expect(alpha.blocks.filter(b => b.type === 'group').map(g => g.title))
      .toEqual(['Beta group', 'Pseudo head — with tail text']);
  });

  it('parses checkbox state + shipped tag', () => {
    const items = alpha.blocks.flatMap(b => b.type === 'items' ? b.items : []);
    expect(items.map(i => i.done)).toEqual([false, true, false, false]);
    expect(items[1].shipped).toBe('v0.7.5');
    expect(items[0].shipped).toBeUndefined();
  });

  it('collects indented sub-bullets', () => {
    const items = alpha.blocks.flatMap(b => b.type === 'items' ? b.items : []);
    expect(items[1].subs).toEqual(['sub-bullet one', 'sub-bullet two']);
  });

  it('parses tables, skipping the --- separator', () => {
    const table = alpha.blocks.find(b => b.type === 'table');
    expect(table?.type === 'table' && table.rows).toEqual([['Key', 'Tool'], ['A', 'Select'], ['B', 'Blade']]);
  });
});

describe('roadmapStats', () => {
  it('counts open/done', () => {
    const s = roadmapStats(parseRoadmap(MD));
    expect(s).toEqual({ open: 4, done: 1, total: 5 });
  });
});

describe('public:/internal: sub-lines', () => {
  it('public: overrides card copy and never lands in subs', () => {
    const doc = parseRoadmap('# R\n## S\n- [ ] **Tech.** jargon detail\n  - public: friendly copy\n');
    const it = doc.sections[0].blocks[0].type === 'items' ? doc.sections[0].blocks[0].items[0] : null as never;
    expect(it.public).toBe('friendly copy');
    expect(it.subs).toHaveLength(0);
  });
  it('internal: marks the item without polluting subs', () => {
    const doc = parseRoadmap('# R\n## S\n- [ ] **Ops.** secret thing\n  - internal: yes\n');
    const it = doc.sections[0].blocks[0].type === 'items' ? doc.sections[0].blocks[0].items[0] : null as never;
    expect(it.internal).toBe(true);
    expect(it.subs).toHaveLength(0);
  });
});
