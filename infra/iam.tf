# Role cho EC2: code dùng quyền tạm thời từ role này, không có access key nào.

data "aws_iam_policy_document" "ec2_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "ec2" {
  name               = "${var.project}-ec2-role"
  assume_role_policy = data.aws_iam_policy_document.ec2_assume.json
}

# Vào máy bằng Session Manager thay cho SSH, nên không cần mở cổng 22.
resource "aws_iam_role_policy_attachment" "ssm" {
  role       = aws_iam_role.ec2.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

# Quyền tối thiểu trên bucket kết quả: ghi CSV vào results/, đọc gói code ở deploy/.
data "aws_iam_policy_document" "s3_access" {
  statement {
    sid       = "WriteResults"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.results.arn}/results/*"]
  }

  statement {
    sid       = "ReadDeployPackage"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.results.arn}/deploy/*"]
  }
}

resource "aws_iam_role_policy" "s3_access" {
  name   = "${var.project}-s3-access"
  role   = aws_iam_role.ec2.id
  policy = data.aws_iam_policy_document.s3_access.json
}

resource "aws_iam_instance_profile" "ec2" {
  name = "${var.project}-ec2-profile"
  role = aws_iam_role.ec2.name
}
