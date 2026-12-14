# Tên bucket là duy nhất trên toàn AWS, nên thêm hậu tố ngẫu nhiên.
resource "random_id" "suffix" {
  byte_length = 4
}

locals {
  suffix       = random_id.suffix.hex
  frontend_dir = "${path.module}/../frontend"
  backend_dir  = "${path.module}/../backend"

  content_types = {
    html = "text/html; charset=utf-8"
    js   = "application/javascript; charset=utf-8"
    css  = "text/css; charset=utf-8"
    png  = "image/png"
    svg  = "image/svg+xml"
    json = "application/json"
  }
}

# ---------- Bucket giao diện: private, chỉ CloudFront đọc qua OAC ----------

resource "aws_s3_bucket" "web" {
  bucket        = "${var.project}-web-${local.suffix}"
  force_destroy = true
}

resource "aws_s3_bucket_public_access_block" "web" {
  bucket                  = aws_s3_bucket.web.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_object" "frontend" {
  for_each = fileset(local.frontend_dir, "**")

  bucket       = aws_s3_bucket.web.id
  key          = each.value
  source       = "${local.frontend_dir}/${each.value}"
  etag         = filemd5("${local.frontend_dir}/${each.value}")
  content_type = lookup(local.content_types, regex("[^.]+$", each.value), "application/octet-stream")
}

# ---------- Bucket kết quả: CSV sau mỗi lượt quiz và gói code backend ----------

resource "aws_s3_bucket" "results" {
  bucket        = "${var.project}-results-${local.suffix}"
  force_destroy = true
}

resource "aws_s3_bucket_public_access_block" "results" {
  bucket                  = aws_s3_bucket.results.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# Đóng gói thư mục backend (bỏ node_modules, .env, exports) rồi đưa lên deploy/.
# EC2 tải gói này khi khởi động, nên không cần SSH hay scp.
data "archive_file" "backend" {
  type        = "zip"
  source_dir  = local.backend_dir
  output_path = "${path.module}/build/backend.zip"
  excludes    = ["node_modules", "node_modules/**", ".env", "exports", "exports/**"]
}

resource "aws_s3_object" "backend_package" {
  bucket = aws_s3_bucket.results.id
  key    = "deploy/backend.zip"
  source = data.archive_file.backend.output_path
  etag   = data.archive_file.backend.output_md5
}
