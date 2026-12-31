const assert = require('node:assert/strict');
const { test } = require('node:test');

const {
  buildReleaseNotes,
  extractChangesSection,
  findPreviousTag,
  formatCommitLines,
} = require('./build-logic-release-notes.cjs');

const sampleReadme = `# @deepctrls/craftjs

## Changes in 0.2.21

- Built-in per-node render error boundaries.
- Auto-recovery when node data changes.

## Changes in 0.2.20

- Repair stale parent references during deserialize.
`;

test('extracts exact version section from logic-package.README.md', () => {
  assert.equal(
    extractChangesSection(sampleReadme, '0.2.21'),
    '- Built-in per-node render error boundaries.\n- Auto-recovery when node data changes.'
  );
  assert.equal(extractChangesSection(sampleReadme, '0.2.99'), '');
});

test('selects highest previous semver tag strictly below current release even if current tag exists', () => {
  assert.equal(
    findPreviousTag(
      ['v0.2.9', 'v0.2.19', 'v0.2.20', 'v0.2.21', 'v0.3.0-rc.1'],
      '0.2.21'
    ),
    'v0.2.20'
  );
  assert.equal(findPreviousTag(['v0.2.21'], '0.2.21'), null);
});

test('formats commit lines, omits current release bump, and stops at previous release bump', () => {
  const lines = formatCommitLines(
    [
      'abc1234\tchore(release): bump @deepctrls/craftjs to 0.2.21',
      '8def17e\tfeat(core): 增加节点级渲染错误边界与自动恢复机制',
      '1376513\tchore(release): bump @deepctrls/craftjs to 0.2.20',
      '549c448\tfix(core): older 0.2.20 fix',
    ],
    '0.2.21'
  );
  assert.deepEqual(lines, [
    '- feat(core): 增加节点级渲染错误边界与自动恢复机制 (8def17e)',
  ]);
});

test('builds complete GitHub release notes with summary, commits, and compare link', () => {
  const notes = buildReleaseNotes({
    version: '0.2.21',
    readme: sampleReadme,
    tags: ['v0.2.19', 'v0.2.20', 'v0.2.21'],
    repository: 'hnldlsjzt/craft.js',
    getCommitLines: (prevTag) => {
      assert.equal(prevTag, 'v0.2.20');
      return [
        '9999999\tchore(release): bump @deepctrls/craftjs to 0.2.21',
        '8def17e\tfeat(core): 增加节点级渲染错误边界与自动恢复机制',
      ];
    },
  });

  assert.match(notes, /## What's Changed/);
  assert.match(notes, /Built-in per-node render error boundaries/);
  assert.match(notes, /## Commits/);
  assert.match(notes, /增加节点级渲染错误边界与自动恢复机制 \(8def17e\)/);
  assert.match(
    notes,
    /\*\*Full Changelog\*\*: https:\/\/github\.com\/hnldlsjzt\/craft\.js\/compare\/v0\.2\.20\.\.\.v0\.2\.21/
  );
});

test('falls back to commit log when README has no Changes section for version', () => {
  const notes = buildReleaseNotes({
    version: '0.2.22',
    readme: sampleReadme,
    tags: ['v0.2.21'],
    repository: 'hnldlsjzt/craft.js',
    getCommitLines: () => ['1112223\tfix(core): handle edge case'],
  });

  assert.doesNotMatch(notes, /## What's Changed/);
  assert.match(notes, /- fix\(core\): handle edge case \(1112223\)/);
  assert.match(notes, /compare\/v0\.2\.21\.\.\.v0\.2\.22/);
});

test('rejects invalid release versions', () => {
  for (const invalid of ['', 'latest', '0.2.21-beta.1']) {
    assert.throws(
      () => buildReleaseNotes({ version: invalid }),
      /stable x\.y\.z/
    );
  }
});
