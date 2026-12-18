#!/usr/bin/env bash
set -euo pipefail
tenant_id="it_concurrent_tenant"
user_id="it_concurrent_staff"
jti_a="it-concurrent-session-device-a-0001"
jti_b="it-concurrent-session-device-b-0002"
result_a="${RUNNER_TEMP:-/tmp}/staff-session-a.txt"
result_b="${RUNNER_TEMP:-/tmp}/staff-session-b.txt"
cleanup() {
  psql -h localhost -U postgres -d akt_mm_test -v ON_ERROR_STOP=1 -c "delete from public.akt_mm_active_staff_sessions where tenant_id = '$tenant_id' and user_id = '$user_id'" >/dev/null
  rm -f "$result_a" "$result_b"
}
trap cleanup EXIT
acquire_sql() {
  local jti="$1"
  psql -h localhost -U postgres -d akt_mm_test -At -v ON_ERROR_STOP=1 -c "select public.akt_mm_acquire_staff_session('$tenant_id', '$user_id', '$jti', now(), now() + interval '12 hours')"
}
acquire_sql "$jti_a" >"$result_a" &
pid_a=$!
acquire_sql "$jti_b" >"$result_b" &
pid_b=$!
wait "$pid_a"
wait "$pid_b"
a="$(tr -d '[:space:]' <"$result_a")"
b="$(tr -d '[:space:]' <"$result_b")"
successes=0
if [[ "$a" == "t" || "$a" == "true" ]]; then successes=$((successes + 1)); fi
if [[ "$b" == "t" || "$b" == "true" ]]; then successes=$((successes + 1)); fi
if [[ "$successes" -ne 1 ]]; then
  echo "Expected exactly one concurrent acquisition to succeed; got A='$a', B='$b'." >&2
  exit 1
fi
echo "Concurrent acquisition PASS: exactly one device acquired the tenant staff session."
