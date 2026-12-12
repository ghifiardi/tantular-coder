// @ts-check
/**
 * Flags patch proposals that touch security-sensitive paths (threat T9: malicious or weakening
 * patches). Flags are advisory metadata for the human reviewer: proposals are never applied, and a
 * flag does not block recording. Matching is case-insensitive.
 */

/** @type {{ id: string, re: RegExp }[]} */
const RULES = [
  { id: 'ci-config', re: /(^|\/)(\.github|\.gitlab-ci\.yml|\.circleci|jenkinsfile|azure-pipelines\.yml|\.buildkite)(\/|$)/i },
  { id: 'tests', re: /(^|\/)(tests?|__tests__|spec|specs)\/|(\.|_)(test|spec)\.[a-z0-9]+$|(^|\/)test_[^/]+$|(^|\/)conftest\.py$/i },
  { id: 'dependency-manifest', re: /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|requirements[^/]*\.txt|pyproject\.toml|poetry\.lock|uv\.lock|setup\.py|setup\.cfg|pipfile(\.lock)?|go\.mod|go\.sum|cargo\.toml|cargo\.lock|gemfile(\.lock)?|pom\.xml|build\.gradle(\.kts)?)$/i },
  { id: 'agent-config', re: /(^|\/)(claude\.md|agents\.md|gemini\.md|\.claude|\.cursor|\.github\/copilot-instructions\.md)(\/|$)/i },
  { id: 'build-or-scripts', re: /(^|\/)(makefile|dockerfile|docker-compose[^/]*\.ya?ml|scripts\/|\.husky\/|\.pre-commit-config\.yaml)/i },
  { id: 'security-code', re: /(^|\/)[^/]*(security|auth|crypto|permission|policy|policies|secret|sanitiz|validat|csrf|session|password|acl)[^/]*(\/|$)/i },
  { id: 'governance', re: /(^|\/)(security\.md|codeowners|\.gitignore|\.gitattributes|license(\.[a-z]+)?)$/i },
];

/**
 * @param {string} relPath workspace-relative path with forward slashes
 * @returns {string[]} sorted, de-duplicated rule ids
 */
export function sensitivePathFlags(relPath) {
  return [...new Set(RULES.filter((r) => r.re.test(relPath)).map((r) => r.id))].sort();
}
