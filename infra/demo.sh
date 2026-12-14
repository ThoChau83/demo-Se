#!/usr/bin/env bash
# Kịch bản demo để quay video. Chạy trong WSL, ở thư mục quiz-app/infra:
#   bash demo.sh --auto    # tự chạy hết 9 cảnh, kể cả trình duyệt, không cần bấm gì
#   bash demo.sh           # chạy từng cảnh, mỗi cảnh chờ Enter, tự thao tác trình duyệt
#   bash demo.sh --auto 4  # chạy tiếp từ cảnh 4 (hạ tầng đã apply xong)
# Admin key và thông tin đăng nhập không bao giờ in ra màn hình.
# Chế độ --auto dùng autodemo/ (Playwright điều khiển Chrome đã cài trên Windows).
# Cài một lần: cd autodemo && npm install

set -uo pipefail
cd "$(dirname "$0")"

AUTO=0
if [[ "${1:-}" == "--auto" ]]; then AUTO=1; shift; fi
FROM=${1:-1}
AUTODEMO=${AUTODEMO_DIR:-autodemo}

B=$'\e[1m'; CY=$'\e[36m'; GR=$'\e[32m'; RD=$'\e[31m'; YE=$'\e[33m'; DIM=$'\e[2m'; R=$'\e[0m'

scene() { clear; echo "${CY}${B}━━━ Cảnh $1 · $2 ━━━${R}"; echo; }
cmd()   { echo "${B}\$ $*${R}"; }
ok()    { echo "${GR}✔ $*${R}"; }
bad()   { echo "${RD}✘ $*${R}"; }
step()  { echo "${B}$*${R}"; }
note()  { echo "${DIM}$*${R}"; }
pause() {
  echo
  if (( AUTO )); then sleep "${1:-6}"; else read -rp "${YE}▶ Nhấn Enter để sang bước tiếp theo${R}" _; fi
}
run_from() { (( FROM <= $1 )); }
countdown() { # countdown <giây> <thông điệp>
  local left=$1
  while (( left > 0 )); do printf '\r%s' "${DIM}$2: còn ${left} giây   ${R}"; sleep 5; left=$(( left - 5 )); done
  echo
}

out()  { terraform output -raw "$1" 2>/dev/null; }
site() { local s; s=$(out quiz_url); echo "${s%/}"; }

# Trong WSL có thể chỉ có node của Windows (node.exe): khi đó đổi đường dẫn sang dạng Windows.
NODE=$(command -v node || command -v node.exe || true)
nodepath() { if [[ "$NODE" == *.exe ]]; then wslpath -w "$1"; else echo "$1"; fi; }
[[ -n "$NODE" ]] || { bad "Không tìm thấy node hoặc node.exe"; exit 1; }
browser() { "$NODE" "$(nodepath "$AUTODEMO/browser.mjs")" "$@"; }
if (( AUTO )) && [[ ! -d "$AUTODEMO/node_modules/playwright-core" ]]; then
  bad "Thiếu ${AUTODEMO}/node_modules. Chạy npm install trong thư mục đó trước."
  exit 1
fi
APPROVE=(); (( AUTO )) && APPROVE=(-auto-approve)

# ---------- Cảnh 1 ----------
if run_from 1; then
  scene 1 "Toàn bộ hạ tầng nằm trong code"
  cmd "ls"; ls --color=auto *.tf *.tftpl
  echo
  cmd "terraform version"; terraform version | head -1
  pause 4
  echo
  step "EC2 chỉ nhận traffic từ CloudFront:"
  cmd "grep -A7 ec2_http_from_cloudfront security.tf"
  grep -A7 'resource "aws_vpc_security_group_ingress_rule" "ec2_http_from_cloudfront"' security.tf
  pause 6
  echo
  step "Database không public, nằm trong private subnet:"
  cmd "grep -E 'subnet_group|publicly_accessible|multi_az' rds.tf"
  grep -E 'db_subnet_group_name|publicly_accessible|multi_az' rds.tf
  pause 6
fi

# ---------- Cảnh 2 ----------
if run_from 2; then
  scene 2 "Dựng hạ tầng bằng một lệnh"
  terraform init -input=false > /dev/null
  cmd "terraform apply ${APPROVE[*]}"
  terraform apply "${APPROVE[@]}" || { bad "terraform apply lỗi"; exit 1; }
  echo
  ok "Web quiz:   $(site)/"
  ok "Điều khiển: $(site)/host.html"
  pause
fi

SITE=$(site)
[[ -n "$SITE" ]] || { bad "Chưa có hạ tầng. Chạy lại từ cảnh 2."; exit 1; }

# ---------- Cảnh 3 ----------
if run_from 3; then
  scene 3 "Chờ EC2 tự cài app"
  cmd "curl ${SITE}/api/health"
  start=$(date +%s)
  until curl -s --max-time 5 "${SITE}/api/health" | grep -q '"ok":true'; do
    sleep 10
    waited=$(( $(date +%s) - start ))
    note "  chưa sẵn sàng, đã chờ ${waited} giây..."
    if (( waited > 900 )); then
      bad "Quá 15 phút. Vào EC2 bằng Session Manager và xem: sudo tail -n 100 /var/log/cloud-init-output.log"
      exit 1
    fi
  done
  curl -s "${SITE}/api/health"; echo
  ok "App đã chạy, truy cập qua CloudFront bằng HTTPS"
  (( AUTO )) || { out admin_key | clip.exe 2>/dev/null && ok "Đã copy admin key vào clipboard (không hiện lên màn hình)"; }
  pause
fi

# ---------- Cảnh 4 ----------
if run_from 4; then
  scene 4 "Cả lớp vào chơi: người thật cùng 30 bot"
  if (( AUTO )); then
    step "Trái: trang điều khiển. Phải: điện thoại người chơi. Cùng lúc có 30 bot vào phòng."
    out admin_key | browser quiz --url "$SITE" \
      --bots "$(nodepath ../loadtest/bots.mjs)" \
      --questions "$(nodepath ../backend/db/questions.json)" --minutes 2 \
      || bad "Cảnh trình duyệt lỗi, chạy tiếp các cảnh sau"
  else
    step "1. Mở ${SITE}/host.html, dán admin key (Ctrl+V), bấm Reset."
    step "2. Quay lại đây, nhấn Enter để thả 30 bot vào phòng chờ."
    step "3. Vào ${SITE}/ bằng điện thoại, nhập MSSV và họ tên."
    step "4. Trên host.html: đặt thời gian 2 phút, bấm Mở quiz, rồi làm bài trên điện thoại."
    step "5. Hết giờ thì xem bảng xếp hạng trên host.html và kết quả trên điện thoại."
    pause
    out admin_key | clip.exe 2>/dev/null
    cmd "node loadtest/bots.mjs --url ${SITE} --users 30"
    "$NODE" "$(nodepath ../loadtest/bots.mjs)" --url "$SITE" --users 30 --min-sec 30 --max-sec 90
  fi
  pause
fi

# ---------- Cảnh 5 ----------
if run_from 5; then
  scene 5 "Kết quả tự lưu lên S3"
  bucket=$(out results_bucket)
  cmd "aws s3 ls s3://${bucket}/results/"
  aws s3 ls "s3://${bucket}/results/"
  ok "EC2 ghi file CSV bằng IAM Role, trong code không có access key"
  pause
fi

# ---------- Cảnh 6 ----------
if run_from 6; then
  scene 6 "Cố tình đi đường tắt: phải bị chặn"

  step "1. Đi đúng đường, qua CloudFront"
  cmd "curl ${SITE}/api/health"
  curl -s --max-time 10 "${SITE}/api/health"; echo
  ok "Vào được"
  echo
  pause 3

  step "2. Mở thẳng file trên S3, bỏ qua CloudFront"
  s3url=$(out s3_direct_url)
  cmd "curl -o /dev/null -w '%{http_code}' ${s3url}"
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$s3url")
  if [[ "$code" == 403 ]]; then ok "HTTP ${code}: bị từ chối. Bucket private, chỉ CloudFront đọc được"; else bad "HTTP ${code}"; fi
  (( AUTO )) && { sleep 2; browser s3 --url "$s3url"; }
  echo
  pause 3

  step "3. Gọi thẳng vào EC2"
  ip=$(out ec2_public_ip)
  cmd "curl --max-time 5 http://${ip}/api/health"
  if curl -s --max-time 5 "http://${ip}/api/health" > /dev/null; then bad "Vào được!"; else ok "Không kết nối được. Security Group chỉ nhận traffic từ CloudFront"; fi
  echo
  pause 3

  step "4. Kết nối thẳng vào database"
  db=$(out rds_endpoint)
  cmd "getent hosts ${db}"
  getent hosts "$db" || true
  cmd "nc -z -w 5 ${db} 5432"
  if nc -z -w 5 "$db" 5432 2> /dev/null; then bad "Vào được!"; else ok "Không kết nối được. RDS ở private subnet, chỉ nhận từ EC2"; fi
  pause 8
fi

# ---------- Cảnh 7 ----------
if run_from 7; then
  scene 7 "Đo tải: 50 người làm bài cùng lúc"
  cmd "node loadtest/run.mjs --url ${SITE} --admin-key ******** --users 50 --reset --cleanup"
  "$NODE" "$(nodepath ../loadtest/run.mjs)" --url "$SITE" --admin-key "$(out admin_key)" --users 50 --reset --cleanup
  pause 10
fi

# ---------- Cảnh 8 ----------
if run_from 8; then
  scene 8 "Giám sát và cấu hình trên AWS Console"
  read -ra PAGES <<< "$(out console_pages)"
  if (( AUTO )); then
    countdown 180 "Chờ CloudWatch cập nhật số liệu của đoạn đo tải"
    # Phiên Console tạm thời, chỉ đọc, hết hạn sau 1 giờ. Không in ra màn hình.
    creds=$(aws sts get-federation-token --name quiz-demo --duration-seconds 3600 \
      --policy-arns arn=arn:aws:iam::aws:policy/ReadOnlyAccess --query Credentials --output json 2> /dev/null)
    if [[ -n "$creds" ]]; then
      step "Mở VPC, Security Group, RDS, IAM Role và dashboard CloudWatch"
      printf '%s' "$creds" | browser console "${PAGES[@]}" || bad "Không mở được AWS Console"
    else
      bad "Không tạo được phiên Console tạm thời, bỏ qua cảnh này"
    fi
  else
    step "Mở các trang sau trên AWS Console:"
    printf '  %s\n' "${PAGES[@]}"
  fi
  pause
fi

# ---------- Cảnh 9 ----------
if run_from 9; then
  scene 9 "Xóa sạch bằng một lệnh"
  cmd "terraform destroy ${APPROVE[*]}"
  terraform destroy "${APPROVE[@]}" && ok "Đã xóa toàn bộ tài nguyên, không còn tốn tiền"
  echo
  ok "DEMO XONG. Có thể dừng quay."
fi
