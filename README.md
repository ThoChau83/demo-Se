# Web quiz - Seminar AWS nhóm 8

Mỗi người tự làm 15 câu theo tốc độ riêng, có giờ chót chung. Trước khi quiz đóng, người chơi chỉ thấy số câu đúng của mình. Đáp án và bảng xếp hạng hiện khi quiz đóng. Xếp hạng theo số câu đúng, bằng điểm thì ai ít thời gian hơn xếp trên. Thời gian do server đo, từ lúc người chơi mở câu hỏi đến lúc bấm nộp.

```text
Điện thoại ──HTTPS──> CloudFront ──/*──────> S3 (giao diện, private)
                          └──/api/*──> EC2 (Node.js) ──> RDS PostgreSQL (private subnet)
                                         └── IAM Role ──> S3 (file CSV kết quả)
```

Toàn bộ hạ tầng AWS được viết bằng **Terraform** trong [`infra/`](infra/README.md): một lệnh `terraform apply` tạo 42 tài nguyên và tự cài app lên EC2, một lệnh `terraform destroy` xóa sạch. Lần chạy thử ngày 14/12/2026: apply khoảng 11 phút, destroy khoảng 6 phút.

```text
quiz-app/
├── backend/            Node.js + Express + PostgreSQL, chạy trên EC2
│   ├── src/            server.js (API), quiz.js (logic), export.js (CSV lên S3)
│   ├── db/             schema.sql, questions.json (bộ 15 câu hỏi kèm đáp án)
│   ├── scripts/        setup-db.js: tạo bảng, nạp câu hỏi
│   └── deploy/         quiz.service (systemd cho EC2)
├── frontend/           HTML/CSS/JS thuần, đưa lên S3
│   ├── index.html      màn hình người chơi (điện thoại)
│   └── host.html       màn hình điều khiển (máy chiếu)
├── infra/              Terraform cho toàn bộ hạ tầng AWS, demo.sh để chạy demo
└── loadtest/           run.mjs: đo tải; bots.mjs: người chơi ảo cho buổi demo
```

## Chạy thử trên máy

Cần Node 20.6 trở lên và Docker.

```bash
# 1. Database (cổng 5433 để không đụng PostgreSQL khác trên máy)
docker run -d --name quiz-pg -e POSTGRES_USER=quiz -e POSTGRES_PASSWORD=quiz \
  -e POSTGRES_DB=quiz -p 5433:5432 postgres:17-alpine
# Lần sau chỉ cần: docker start quiz-pg

# 2. Backend
cd backend
npm install
cp .env.example .env      # sửa ADMIN_KEY, tối thiểu 12 ký tự
npm run db:setup          # tạo bảng, nạp câu hỏi
npm run dev               # http://localhost:3000
```

- Người chơi: <http://localhost:3000>
- Điều khiển: <http://localhost:3000/host.html>, nhập `ADMIN_KEY`

Sửa câu hỏi trong `backend/db/questions.json` rồi chạy lại `npm run db:setup`. Không chạy lệnh này khi quiz đang diễn ra.

## Dùng trong buổi

1. **Trước giờ:** mở `host.html`, bấm **Reset** để xóa dữ liệu thử (gõ `RESET` để xác nhận).
2. **09:01:** chiếu QR, cả lớp vào phòng chờ. Ô "Đã vào phòng" tăng dần.
3. **09:03:** đặt thời gian 6 phút, bấm **Mở quiz**. Điện thoại tự chuyển sang câu hỏi.
4. **09:09:** quiz tự đóng khi hết giờ. Nếu mọi người đã nộp sớm thì bấm **Đóng quiz ngay**.
5. Khoảng 10 giây sau khi đóng, server chấm xong:
   - màn hình điều khiển hiện top 3, bảng xếp hạng và 3 câu sai nhiều nhất;
   - điện thoại hiện hạng, đáp án và giải thích;
   - file CSV tự lưu lên S3.

Nếu lưu S3 lỗi, bấm **Tải CSV về máy** để có bản dự phòng.

Một số tình huống người chơi hay gặp:

- **Tải lại trang hoặc tắt trình duyệt giữa chừng:** mở lại vẫn vào đúng bài đang làm, các câu đã chọn còn nguyên.
- **Mất mạng:** máy tự gửi lại câu chưa lưu được.
- **Hết giờ mà chưa bấm nộp:** các câu đã chọn vẫn được chấm. Thời gian của người đó tính đến lúc quiz đóng.
- **Mỗi MSSV chỉ chơi một lượt.** Nếu một bạn đổi máy giữa chừng thì không vào lại được bằng MSSV đó.

## Đo tải

```bash
# Từ thư mục quiz-app
node loadtest/run.mjs --url http://localhost:3000 --admin-key <key> --users 60 --reset --cleanup
```

Script tạo bot có MSSV bắt đầu bằng `99`, cho vào phòng, mở quiz, trả lời ngẫu nhiên rồi nộp. Sau đó nó tự chấm lại bài của từng bot theo đáp án công bố và so với điểm server trả về. `--reset` xóa dữ liệu cũ trước khi chạy, `--cleanup` xóa bot sau khi chạy. `--think 0` bỏ thời gian nghĩ để dồn tải tối đa.

**Kết quả trên laptop, ngày 22/11/2026.** Không phải số đo trên AWS.

| Kịch bản                    | Request | Lỗi | Chấm đúng | p95 chậm nhất               |
| --------------------------- | ------- | --- | --------- | --------------------------- |
| 60 người, nghĩ 0,5-2 giây   | 1.618   | 0   | 60/60     | 160 ms (`GET /questions`)   |
| 300 người, không nghĩ       | 7.648   | 0   | 300/300   | 1,7 s (`GET /questions`)    |

**Kết quả trên AWS, qua CloudFront (Region Singapore, EC2 `t3.micro`, RDS `db.t3.micro`):**

| Ngày       | Kịch bản                  | Request | Lỗi | Chấm đúng | p95 chậm nhất |
| ---------- | ------------------------- | ------- | --- | --------- | ------------- |
| 25/11/2026 | 50 người, nghĩ 0,5-2 giây | 1.339   | 0   | 50/50     | 157 ms        |
| 14/12/2026 | 50 người, nghĩ 0,5-2 giây | 1.342   | 0   | 50/50     | 51 ms         |

Khi chạy bằng script này, mọi request đều đi ra từ một máy, còn trên lớp request đến từ nhiều điện thoại khác nhau.

## Đưa lên AWS

> **Cách nên dùng: Terraform trong [`infra/`](infra/README.md).** Các bước thủ công dưới đây là cách nhóm dựng bằng AWS Console cho buổi seminar ngày 30/11/2026, giữ lại để tham khảo.

Tất cả ở Region `ap-southeast-1`.

1. **RDS PostgreSQL** (`db.t3.micro`, Single-AZ):
   - đặt ở private subnet, tắt Public access;
   - Security Group chỉ nhận cổng 5432 từ Security Group của EC2.
2. **Hai bucket S3**, cả hai đều chặn public:
   - bucket giao diện;
   - bucket kết quả.
3. **IAM Role cho EC2:** chỉ cho phép `s3:PutObject` trên `arn:aws:s3:::<bucket-ket-qua>/results/*`.
4. **EC2** (`t3.micro`, Amazon Linux 2023, public subnet):
   - gắn Elastic IP và IAM Role ở bước 3;
   - Security Group chỉ nhận cổng 80 từ managed prefix list `com.amazonaws.global.cloudfront.origin-facing`.
5. **Cài app trên EC2:**
   ```bash
   sudo dnf install -y nodejs22      # hoặc nodejs20; kiểm tra lại bằng: node -v
   sudo mkdir -p /opt/quiz-app && sudo chown ec2-user /opt/quiz-app
   # copy thư mục backend/ lên /opt/quiz-app/backend (scp hoặc git clone)
   cd /opt/quiz-app/backend && npm ci --omit=dev
   curl -o /opt/quiz-app/global-bundle.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
   ```
   File `/opt/quiz-app/backend/.env`:
   ```ini
   DATABASE_URL=postgres://<user>:<mat-khau>@<rds-endpoint>:5432/<ten-db>
   DB_SSL=verify
   DB_SSL_CA=/opt/quiz-app/global-bundle.pem
   ADMIN_KEY=<chuỗi ngẫu nhiên, ví dụ từ: openssl rand -hex 16>
   PORT=80
   SERVE_FRONTEND=0
   RESULTS_BUCKET=<bucket-ket-qua>
   AWS_REGION=ap-southeast-1
   ```
   Sau đó:
   ```bash
   npm run db:setup
   sudo cp deploy/quiz.service /etc/systemd/system/ && sudo systemctl daemon-reload
   sudo systemctl enable --now quiz
   journalctl -u quiz -f             # xem log
   ```
   Nếu `which node` không ra `/usr/bin/node`, sửa dòng `ExecStart` trong `quiz.service` cho đúng đường dẫn.
6. **Đưa giao diện lên S3:**
   ```bash
   aws s3 sync frontend/ s3://<bucket-giao-dien>/ --delete
   ```
7. **CloudFront:**
   - **Origin S3** (bucket giao diện): dùng Origin Access Control. Default root object là `index.html`.
   - **Origin EC2:** dùng public DNS của Elastic IP, HTTP only, cổng 80.
   - **Default behavior (`*`)** đi tới origin S3. Viewer protocol: Redirect HTTP to HTTPS.
   - **Behavior `/api/*`** đi tới origin EC2:
     - Allowed methods: GET, HEAD, OPTIONS, PUT, POST, PATCH, DELETE.
     - Cache policy `CachingDisabled`. Nếu bật cache, sinh viên sẽ nhận trạng thái cũ.
     - Origin request policy `AllViewerExceptHostHeader`, để header `X-Player-Token` và `X-Admin-Key` đi tới được EC2.
8. **Kiểm tra:**
   - `https://<id>.cloudfront.net/api/health` trả về `{"ok":true}`;
   - chạy load test qua URL CloudFront;
   - bấm **Reset** trên `host.html`.

App chỉ chạy được trên **một** EC2. Trạng thái quiz được giữ cả trong bộ nhớ của tiến trình Node, nên muốn chạy nhiều máy sau Load Balancer thì phải sửa lại phần này.
