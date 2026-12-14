variable "region" {
  description = "Region chạy EC2, RDS, S3. CloudFront là dịch vụ toàn cầu."
  type        = string
  default     = "ap-southeast-1"
}

variable "project" {
  description = "Tiền tố cho tên tài nguyên. Chỉ chữ thường, số và dấu gạch ngang."
  type        = string
  default     = "quiz-nhom8"
}

variable "ec2_instance_type" {
  type    = string
  default = "t3.micro"
}

variable "db_instance_class" {
  type    = string
  default = "db.t3.micro"
}

variable "alert_email" {
  description = "Email nhận cảnh báo CPU và chi phí. Để trống thì không tạo subscription và budget."
  type        = string
  default     = ""
}

variable "budget_limit_usd" {
  description = "Mức chi phí mỗi tháng (USD) để AWS Budgets gửi cảnh báo."
  type        = number
  default     = 30
}
