#!/usr/bin/env bash
set -euo pipefail
: "$MYSQL_CONTAINER"
out=_qs/checks
mkdir -p "$out"
tests=(cargo test --locked --manifest-path services/cms/Cargo.toml)
"${tests[@]}" -- --list > "$out/registered.txt"
"${tests[@]}" -- --ignored --list > "$out/separate.txt"
"${tests[@]}" | tee "$out/standard.txt"
grep -E '^test result: ok\. [1-9][0-9]* passed; 0 failed;' "$out/standard.txt" >> "$GITHUB_STEP_SUMMARY"

# Each destructive fixture owns its database. Refuse to silently omit new ignored tests.
create_db() {
  docker exec -e MYSQL_PWD=disposable "$MYSQL_CONTAINER" mysql -uroot -e "CREATE DATABASE $1 CHARACTER SET utf8mb4"
}
i=0
while read -r test; do
  i=$((i + 1))
  case "$test" in
    tests::static_zod_checks_exported_legacy_configs) ;;
    *mysql*)
      db="quillstack_test_ci_$i"
      create_db "$db"
      export CMS_TEST_MYSQL_URL="mysql://root:disposable@127.0.0.1:3306/$db"
      export CMS_PLUGIN_TEST_MYSQL_URL="$CMS_TEST_MYSQL_URL"
      ;;
    *) echo "::error::Unclassified ignored Rust test $test"; exit 1 ;;
  esac
  "${tests[@]}" "$test" -- --ignored --exact | tee "$out/case-$i.txt"
  grep -q '1 passed; 0 failed' "$out/case-$i.txt"
  echo "- Passed $test" >> "$GITHUB_STEP_SUMMARY"
done < <(sed -n 's/: test$//p' "$out/separate.txt")
test "$i" -ge 9
sed -n 's/: test$//p' "$out/registered.txt" | sort > "$out/expected.txt"
sed -n 's/^test \(.*\) \.\.\. ok$/\1/p' "$out/standard.txt" "$out"/case-*.txt | sort > "$out/observed.txt"
diff -u "$out/expected.txt" "$out/observed.txt"
echo "Rust cases executed: $(wc -l < "$out/observed.txt")" >> "$GITHUB_STEP_SUMMARY"
create_db quillstack_test_ci_migration
