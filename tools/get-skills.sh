#!/bin/sh
# Re-download the design/testing skills TickLab was built with into .claude/skills (run from the project root).
set -e
tmp=$(mktemp -d)
git clone -q --depth 1 https://github.com/anthropics/skills "$tmp/a"
git clone -q --depth 1 https://github.com/Leonxlnx/taste-skill "$tmp/t"
git clone -q --depth 1 https://github.com/mengto/skills "$tmp/m"
mkdir -p .claude/skills
cp -R "$tmp/a/skills/frontend-design" "$tmp/a/skills/webapp-testing" "$tmp/t/skills/taste-skill" \
  "$tmp/m/agent-skills/ui/design-first-ui-prompting" "$tmp/m/agent-skills/web-design/number-details" \
  "$tmp/m/agent-skills/workflow/workflow-progress-screenshots" .claude/skills/
rm -rf "$tmp"
echo "Skills installed in .claude/skills"
