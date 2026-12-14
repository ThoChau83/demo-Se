# Hạ tầng AWS bằng Terraform

Thư mục này dựng lại toàn bộ hạ tầng của web quiz trên AWS bằng một lệnh `terraform apply`, kể cả cài app lên EC2. Xong việc thì `terraform destroy` xóa sạch.

```text
Điện thoại ──HTTPS──> CloudFront ──/*──────> S3 (giao diện, private, OAC)
                          │
                          └──/api/*──> EC2 t3.micro (Node.js, public subnet)
                                        │  SG: chỉ nhận cổng 80 từ CloudFront
                                        ├──IAM Role──> S3 (CSV kết quả)
                                        └──5432────> RDS PostgreSQL (private subnet)
                                                     SG: chỉ nhận từ SG của EC2
CloudWatch: alarm CPU, dashboard        AWS Budgets: cảnh báo chi phí
```

| File | Tạo gì |
| --- | --- |
| `network.tf` | VPC `10.0.0.0/16`, 2 public subnet, 2 private subnet ở 2 AZ, Internet Gateway, route table. Không có NAT Gateway |
| `security.tf` | Security Group của EC2 (cổng 80 từ prefix list CloudFront) và của RDS (cổng 5432 từ SG của EC2) |
| `rds.tf` | RDS PostgreSQL 17, `db.t3.micro`, Single-AZ, không public, mật khẩu sinh ngẫu nhiên |
| `s3.tf` | Bucket giao diện và bucket kết quả, đều chặn public. Upload giao diện và gói code backend |
| `iam.tf` | Role cho EC2: Session Manager, ghi `results/`, đọc `deploy/`. Không có access key nào |
| `ec2.tf`, `user_data.sh.tftpl` | EC2 Amazon Linux 2023 và Elastic IP. Script khởi động cài Node.js, tải code, tạo `.env`, nạp câu hỏi, chạy systemd |
| `cloudfront.tf` | Distribution 2 origin, OAC, behavior `/api/*` tắt cache, bucket policy |
| `monitoring.tf` | Alarm CPU, dashboard CloudWatch, SNS email, AWS Budgets |

## Cần có

- Terraform 1.6 trở lên và AWS CLI v2. Nhóm chạy trong WSL Ubuntu (Terraform 1.17, AWS CLI 2.36). Trên Windows có thể cài bằng `winget install Hashicorp.Terraform` và `winget install Amazon.AWSCLI`.
- Thông tin đăng nhập AWS cho Terraform: tạo access key cho IAM user của mình (IAM → Users → Security credentials → Create access key → Command Line Interface), rồi chạy `aws configure`, chọn region `ap-southeast-1`. Kiểm tra bằng `aws sts get-caller-identity`. Xóa access key sau khi xong việc.

## Chạy

```bash
cd quiz-app/infra
cp terraform.tfvars.example terraform.tfvars   # sửa alert_email
terraform init
terraform plan      # xem trước: 42 tài nguyên sẽ được tạo
terraform apply
```

- `apply` mất khoảng 15-20 phút. Lâu nhất là RDS (khoảng 10 phút) và CloudFront (5-10 phút).
- Sau khi `apply` xong, EC2 cần thêm 3-5 phút để cài app. Mở `health_url` trong output, ra `{"ok":true}` là xong.
- Lấy khóa trang điều khiển: `terraform output -raw admin_key`.
- Nếu có `alert_email`, AWS gửi email xác nhận SNS. Bấm **Confirm subscription** để nhận cảnh báo.

Nếu app không lên, vào EC2 bằng Session Manager (EC2 → Connect → Session Manager) và xem:

```bash
sudo tail -n 100 /var/log/cloud-init-output.log   # log cài đặt
systemctl status quiz --no-pager                  # trạng thái app
journalctl -u quiz -n 50 --no-pager               # log app
```

## Kiểm tra bảo mật khi demo

`terraform output demo_checks` in sẵn 3 phép thử. Cả ba phải bị chặn:

1. Mở thẳng file trên S3: **AccessDenied**.
2. `Test-NetConnection <ec2_public_ip> -Port 80`: **False**, vì EC2 chỉ nhận từ CloudFront.
3. `Test-NetConnection <rds_endpoint> -Port 5432`: **False**, vì RDS ở private subnet.

Đo tải: `terraform output load_test_command`, chạy ở thư mục `quiz-app`.

## Chạy demo từng bước

`bash demo.sh` (trong WSL, thư mục `infra`) chạy lần lượt 9 cảnh, mỗi cảnh chờ Enter:

1. Xem code.
2. `terraform apply`.
3. Chờ app trên EC2 sẵn sàng.
4. Chơi quiz cùng 30 bot (`loadtest/bots.mjs`).
5. Xem file CSV trên S3.
6. Thử các đường tắt bị chặn.
7. Đo tải 50 người.
8. Xem dashboard CloudWatch.
9. `terraform destroy`.

Admin key được copy vào clipboard, không in ra màn hình. Muốn chạy tiếp từ một cảnh thì dùng `bash demo.sh 4`.

`bash demo.sh --auto` chạy hết 9 cảnh mà không cần bấm gì: tự `apply` và `destroy`, và dùng Playwright điều khiển Chrome cho phần trình duyệt. Riêng ở cảnh AWS Console, script tạo một phiên Console tạm thời chỉ đọc bằng `sts get-federation-token`. Trước lần đầu, cài Playwright bằng `cd autodemo && npm install`. Máy cần có Google Chrome và Node.js; script tự gọi `node.exe` của Windows nếu chạy trong WSL. Video demo của nhóm được quay bằng chế độ này.

## Xóa

```powershell
terraform destroy
```

Mất khoảng 10-15 phút, chủ yếu chờ CloudFront tắt. Bucket được xóa cả nội dung (`force_destroy`), RDS không giữ snapshot. Nếu cần giữ file CSV kết quả thì tải về trước.

## Ghi chú

- **Không commit** `terraform.tfstate` và `terraform.tfvars`. State chứa mật khẩu RDS và `admin_key`. `.gitignore` đã chặn các file này.
- Mật khẩu RDS và `admin_key` được truyền vào EC2 qua user data, nên ai có quyền xem user data trong tài khoản đều đọc được. Chấp nhận được cho demo. Hệ thống thật nên để chúng trong AWS Secrets Manager hoặc SSM Parameter Store.
- Chỉ chạy được một EC2: trạng thái quiz được giữ trong bộ nhớ tiến trình Node. Muốn chạy nhiều máy sau Load Balancer thì phải chuyển trạng thái này vào database.
- Chi phí ước tính khi chạy: vài cent mỗi giờ (EC2, RDS, IPv4 public). Dựng xong, demo, rồi `destroy` ngay.
