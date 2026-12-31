const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function parseSemver(tagOrVersion) {
  const normalized = String(tagOrVersion).replace(/^v/, '');
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(normalized);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

function compareSemver(a, b) {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

function extractChangesSection(readme, version) {
  const escaped = version.replace(/\./g, '\\.');
  const headingRegex = new RegExp(`^## Changes in ${escaped}\\s*$`, 'm');
  const match = headingRegex.exec(readme);
  if (!match) return '';

  const afterHeading = readme.slice(match.index + match[0].length);
  const nextHeading = /^##\s+/m.exec(afterHeading);
  const body = nextHeading
    ? afterHeading.slice(0, nextHeading.index)
    : afterHeading;
  return body.trim();
}

function findPreviousTag(tags, currentVersion) {
  const current = parseSemver(currentVersion);
  if (!current) {
    throw new Error(
      'Expected a stable x.y.z version when building release notes.'
    );
  }

  const candidates = tags
    .map((raw) => String(raw).trim())
    .filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag))
    .map((tag) => ({ tag, parsed: parseSemver(tag) }))
    .filter(
      (item) => item.parsed && compareSemver(item.parsed, current) < 0
    )
    .sort((left, right) => compareSemver(right.parsed, left.parsed));

  return candidates.length > 0 ? candidates[0].tag : null;
}

function formatCommitLines(rawLines, version) {
  const parsed = rawLines
    .map((line) => String(line).trim())
    .filter(Boolean)
    .map((line) => {
      const tabIndex = line.indexOf('\t');
      if (tabIndex === -1) return { hash: '', subject: line };
      return {
        hash: line.slice(0, tabIndex).trim(),
        subject: line.slice(tabIndex + 1).trim(),
      };
    })
    .filter((entry) => entry.subject.length > 0);

  const bumpPrefix = 'chore(release): bump @deepctrls/craftjs to ';
  const bumpSubject = `${bumpPrefix}${version}`;
  const scoped = [];
  for (const entry of parsed) {
    if (
      entry.subject.startsWith(bumpPrefix) &&
      entry.subject !== bumpSubject
    ) {
      break;
    }
    scoped.push(entry);
  }

  const filtered =
    scoped.length > 1
      ? scoped.filter((entry) => entry.subject !== bumpSubject)
      : scoped;

  return filtered.map((entry) =>
    entry.hash ? `- ${entry.subject} (${entry.hash})` : `- ${entry.subject}`
  );
}

function buildReleaseNotes({
  version,
  readme = '',
  tags = [],
  getCommitLines = () => [],
  repository = '',
}) {
  if (!parseSemver(version)) {
    throw new Error(
      'Expected a stable x.y.z RELEASE_VERSION when building release notes.'
    );
  }

  const changesSection = extractChangesSection(readme, version);
  const previousTag = findPreviousTag(tags, version);
  const commitLines = formatCommitLines(getCommitLines(previousTag), version);

  const sections = [];
  if (changesSection) {
    sections.push(`## What's Changed\n\n${changesSection}`);
  }
  if (commitLines.length > 0) {
    sections.push(`## Commits\n\n${commitLines.join('\n')}`);
  }
  if (sections.length === 0) {
    sections.push(`Release \`@deepctrls/craftjs@${version}\`.`);
  }
  if (repository && previousTag) {
    sections.push(
      `**Full Changelog**: https://github.com/${repository}/compare/${previousTag}...v${version}`
    );
  }

  return `${sections.join('\n\n')}\n`;
}

function runGit(args, cwd) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .split(/\r?\n/)
      .filter(Boolean);
  } catch {
    return [];
  }
}

function main() {
  const outputPath = process.argv[2];
  const root = path.resolve(__dirname, '..');
  const metadata = require('./logic-package.json');
  const version = process.env.RELEASE_VERSION || metadata.version;
  const repository = process.env.GITHUB_REPOSITORY || 'hnldlsjzt/craft.js';
  const readmePath = path.join(__dirname, 'logic-package.README.md');
  const readme = fs.existsSync(readmePath)
    ? fs.readFileSync(readmePath, 'utf8')
    : '';
  const tags = runGit(['tag', '--list', 'v*'], root);

  const notes = buildReleaseNotes({
    version,
    readme,
    tags,
    repository,
    getCommitLines: (previousTag) => {
      const rangeArgs = previousTag
        ? [`${previousTag}..HEAD`]
        : ['-n', '10', 'HEAD'];
      return runGit(
        ['log', '--no-merges', '--format=%h%x09%s', ...rangeArgs],
        root
      );
    },
  });

  if (outputPath) {
    fs.writeFileSync(outputPath, notes, 'utf8');
  } else {
    process.stdout.write(notes);
  }
}

module.exports = {
  buildReleaseNotes,
  extractChangesSection,
  findPreviousTag,
  formatCommitLines,
};

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
