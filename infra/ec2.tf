# AMI Amazon Linux 2023 mới nhất, lấy từ tham số công khai của AWS.
data "aws_ssm_parameter" "al2023" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64"
}

# Khóa cho trang /host.html. Xem bằng: terraform output -raw admin_key
resource "random_password" "admin_key" {
  length  = 32
  special = false
}

resource "aws_instance" "api" {
  ami                    = nonsensitive(data.aws_ssm_parameter.al2023.value)
  instance_type          = var.ec2_instance_type
  subnet_id              = aws_subnet.public[0].id
  vpc_security_group_ids = [aws_security_group.ec2.id]
  iam_instance_profile   = aws_iam_instance_profile.ec2.name

  # Detailed monitoring: biểu đồ CloudWatch có điểm dữ liệu mỗi phút.
  monitoring = true

  metadata_options {
    http_endpoint = "enabled"
    http_tokens   = "required" # chỉ cho IMDSv2
  }

  root_block_device {
    volume_type = "gp3"
    encrypted   = true
  }

  # Script cài app chạy một lần khi máy khởi động. Đổi code backend thì gói zip đổi,
  # user_data đổi theo, và Terraform tạo máy mới với code mới.
  user_data = templatefile("${path.module}/user_data.sh.tftpl", {
    region         = var.region
    results_bucket = aws_s3_bucket.results.id
    package_md5    = data.archive_file.backend.output_md5
    db_host        = aws_db_instance.main.address
    db_name        = aws_db_instance.main.db_name
    db_username    = aws_db_instance.main.username
    db_password    = random_password.db.result
    admin_key      = random_password.admin_key.result
  })
  user_data_replace_on_change = true

  tags = { Name = "${var.project}-api" }

  # Gói code và quyền IAM phải có trước khi máy khởi động và chạy user_data.
  depends_on = [
    aws_s3_object.backend_package,
    aws_iam_role_policy.s3_access,
    aws_iam_role_policy_attachment.ssm,
  ]

  lifecycle {
    # AMI mới ra hằng tuần. Không thay máy chỉ vì có AMI mới.
    ignore_changes = [ami]
  }
}

# Elastic IP giữ Public DNS cố định cho origin của CloudFront.
resource "aws_eip" "api" {
  domain   = "vpc"
  instance = aws_instance.api.id
  tags     = { Name = "${var.project}-api-eip" }
}
