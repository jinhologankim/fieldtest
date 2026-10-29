# Sourced by setup/start.sh and setup/install.sh: the memory and CPU caps of the loop and the dashboard,
# from `limits` in install.json. The loop shares the server with other work; past MemoryHigh the kernel
# slows fieldtest down, past MemoryMax it kills fieldtest, never the rest of the server.
LIMITS_DEFAULT='{"memoryHigh":"8G","memoryMax":"10G","cpuWeight":50}'

# Bytes of a systemd size: digits with an optional K, M, G or T (base 1024). Empty when not one.
limit_bytes() {
  [[ "$1" =~ ^([1-9][0-9]{0,12})([KMGT]?)$ ]] || return 0
  local n=${BASH_REMATCH[1]}
  case "${BASH_REMATCH[2]}" in
    K) echo $((n << 10)) ;; M) echo $((n << 20)) ;; G) echo $((n << 30)) ;; T) echo $((n << 40)) ;; *) echo "$n" ;;
  esac
}

# service_limits <install.json>: the [Service] lines, or the reason on stderr and a failure.
service_limits() {
  local file=$1 json high max weight high_b max_b
  json=$LIMITS_DEFAULT
  if [ -f "$file" ]; then
    json=$(jq -c --argjson d "$LIMITS_DEFAULT" '$d + (.limits // {})' "$file") || { echo "install.json을 읽지 못했다: $file" >&2; return 1; }
  fi
  high=$(jq -r .memoryHigh <<<"$json")
  max=$(jq -r .memoryMax <<<"$json")
  weight=$(jq -r .cpuWeight <<<"$json")
  high_b=$(limit_bytes "$high")
  max_b=$(limit_bytes "$max")
  [ -n "$high_b" ] || { echo "install.json limits.memoryHigh \"$high\"는 크기가 아니다 (예: 8G, 512M)" >&2; return 1; }
  [ -n "$max_b" ] || { echo "install.json limits.memoryMax \"$max\"는 크기가 아니다 (예: 10G, 512M)" >&2; return 1; }
  [ "$high_b" -le "$max_b" ] || { echo "install.json limits.memoryHigh $high가 memoryMax $max보다 크다" >&2; return 1; }
  [[ "$weight" =~ ^[1-9][0-9]{0,4}$ ]] && [ "$weight" -le 10000 ] || { echo "install.json limits.cpuWeight \"$weight\"는 1~10000 정수가 아니다" >&2; return 1; }
  printf 'MemoryHigh=%s\nMemoryMax=%s\nCPUWeight=%s\n' "$high" "$max" "$weight"
}
