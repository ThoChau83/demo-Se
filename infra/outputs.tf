locals {
  site = "https://${aws_cloudfront_distribution.main.domain_name}"
}

output "quiz_url" {
  description = "Trang người chơi (đưa vào QR)"
  value       = "${local.site}/"
}

output "host_url" {
  description = "Trang điều khiển, đăng nhập bằng admin_key"
  value       = "${local.site}/host.html"
}

output "health_url" {
  description = "Phải trả về {\"ok\":true} khi app đã chạy xong (vài phút sau apply)"
  value       = "${local.site}/api/health"
}

output "admin_key" {
  description = "Xem bằng: terraform output -raw admin_key"
  value       = random_password.admin_key.result
  sensitive   = true
}

output "web_bucket" {
  value = aws_s3_bucket.web.id
}

output "results_bucket" {
  value = aws_s3_bucket.results.id
}

output "ec2_instance_id" {
  value = aws_instance.api.id
}

output "ec2_public_ip" {
  value = aws_eip.api.public_ip
}

output "rds_endpoint" {
  value = aws_db_instance.main.address
}

output "s3_direct_url" {
  description = "Mở thẳng file trên S3, bỏ qua CloudFront: phải bị từ chối (403)"
  value       = "https://${aws_s3_bucket.web.bucket_regional_domain_name}/index.html"
}

output "dashboard_url" {
  description = "Dashboard CloudWatch trên AWS Console"
  value       = "https://${var.region}.console.aws.amazon.com/cloudwatch/home?region=${var.region}#dashboards/dashboard/${aws_cloudwatch_dashboard.main.dashboard_name}"
}

output "console_pages" {
  description = "Các trang AWS Console mở trong video (cách nhau bằng dấu cách)"
  value = join(" ", [
    "https://${var.region}.console.aws.amazon.com/vpcconsole/home?region=${var.region}#VpcDetails:VpcId=${aws_vpc.main.id}",
    "https://${var.region}.console.aws.amazon.com/ec2/home?region=${var.region}#SecurityGroup:groupId=${aws_security_group.ec2.id}",
    "https://${var.region}.console.aws.amazon.com/rds/home?region=${var.region}#database:id=${aws_db_instance.main.identifier};is-cluster=false",
    "https://console.aws.amazon.com/iam/home#/roles/details/${aws_iam_role.ec2.name}?section=permissions",
    "https://${var.region}.console.aws.amazon.com/cloudwatch/home?region=${var.region}#dashboards/dashboard/${aws_cloudwatch_dashboard.main.dashboard_name}",
  ])
}

output "demo_checks" {
  description = "Ba đường tắt phải bị chặn khi demo"
  value       = <<-EOT
    1. Mở thẳng file trên S3, phải ra AccessDenied:
       https://${aws_s3_bucket.web.bucket_regional_domain_name}/index.html
    2. Gọi thẳng EC2 từ laptop (PowerShell), phải ra TcpTestSucceeded : False
       Test-NetConnection ${aws_eip.api.public_ip} -Port 80
    3. Kết nối RDS từ laptop (PowerShell), phải ra TcpTestSucceeded : False
       Test-NetConnection ${aws_db_instance.main.address} -Port 5432
  EOT
}

output "load_test_command" {
  description = "Chạy ở thư mục quiz-app"
  value       = "node loadtest/run.mjs --url ${local.site} --admin-key <admin_key> --users 50 --reset --cleanup"
}
