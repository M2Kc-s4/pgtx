#!/usr/bin/env bash
set -euo pipefail

BENCH_HOST="${BENCH_HOST:-localhost}"

DRIVERS=(pgx bunsql tokio pgtx)
declare -A PORTS=( [pgtx]=3000 [pgx]=3001 [tokio]=3002 [bunsql]=3003 )
QUERIES=(simple users10 users100)
CONCURRENCY=(20 50 200 500 1000)

THREADS=2
DURATION=10s

RESULTS_DIR="results"
RAW_DIR="$RESULTS_DIR/raw"
mkdir -p "$RAW_DIR"

echo "Warming up ..."
for d in "${DRIVERS[@]}"; do
  for q in "${QUERIES[@]}"; do
    curl -sf "http://${BENCH_HOST}:${PORTS[$d]}/${q}" >/dev/null || true
  done
done
sleep 1

parse_wrk() {
  local file=$1 field=$2
  case "$field" in
    rps)      grep -oP 'Requests/sec:\s+\K[\d.]+'  "$file" | head -n1 ;;
    transfer) grep -oP 'Transfer/sec:\s+\K[\d.]+\w+' "$file" | head -n1 ;;
    avg)      grep -oP 'Latency\s+\K[\d.]+\w+'     "$file" | head -n1 ;;
    p50)      grep -oP '50%\s+\K[\d.]+\w+'         "$file" | head -n1 ;;
    p99)      grep -oP '99%\s+\K[\d.]+\w+'         "$file" | head -n1 ;;
    non2xx)   grep -oP 'Non-2xx or 3xx responses:\s+\K\d+' "$file" | head -n1 || true ;;
  esac
}

json_escape() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'
}

MD_ROWS=()
JSON_ENTRIES=()
TOTAL=$(( ${#DRIVERS[@]} * ${#QUERIES[@]} * ${#CONCURRENCY[@]} ))
RUN=0

for q in "${QUERIES[@]}"; do
  for c in "${CONCURRENCY[@]}"; do
    for d in "${DRIVERS[@]}"; do
      RUN=$((RUN + 1))
      url="http://${BENCH_HOST}:${PORTS[$d]}/${q}"
      raw="$RAW_DIR/${d}-${q}-${c}.txt"

      echo "  [${RUN}/${TOTAL}] ${q} c=${c} ${d} ..."
      wrk -t"$THREADS" -c"$c" -d"$DURATION" --latency "$url" > "$raw" 2>&1

      rps=$(parse_wrk "$raw" rps)
      transfer=$(parse_wrk "$raw" transfer)
      avg=$(parse_wrk "$raw" avg)
      p50=$(parse_wrk "$raw" p50)
      p99=$(parse_wrk "$raw" p99)
      non2xx=$(parse_wrk "$raw" non2xx)

      if [ -z "$rps" ]; then
        echo "    WARN: could not parse req/s from $raw" >&2
        rps="0"
      fi

      MD_ROWS+=("| ${q} | ${c} | ${d} | ${rps} | ${p50:-—} | ${p99:-—} | ${transfer:-—} |")
      JSON_ENTRIES+=("{\"query\":\"$(json_escape "$q")\",\"concurrency\":${c},\"driver\":\"$(json_escape "$d")\",\"rps\":${rps},\"avg\":\"$(json_escape "${avg:-}")\",\"p50\":\"$(json_escape "${p50:-}")\",\"p99\":\"$(json_escape "${p99:-}")\",\"transfer\":\"$(json_escape "${transfer:-}")\",\"non2xx\":${non2xx:-0}}")
    done
    MD_ROWS+=("|---|---:|---|---:|---:|---:|---:|")
    sleep 1
  done
done

{
  echo "| Query | Concurrency | Driver | req/s | p50 | p99 | transfer |"
  echo "|---|---:|---|---:|---:|---:|---:|"
  printf '%s\n' "${MD_ROWS[@]}"
} > "$RESULTS_DIR/bench.md"

{
  echo "["
  first=1
  for e in "${JSON_ENTRIES[@]}"; do
    if [ "$first" -eq 1 ]; then first=0; else echo ","; fi
    printf '  %s' "$e"
  done
  echo
  echo "]"
} > "$RESULTS_DIR/bench.json"

echo
echo "==================== RESULTS ===================="
cat "$RESULTS_DIR/bench.md"
echo "================================================="

if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  cat "$RESULTS_DIR/bench.md" >> "$GITHUB_STEP_SUMMARY"
fi