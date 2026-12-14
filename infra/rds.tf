# Mật khẩu chỉ gồm chữ và số, vì nó nằm trong DATABASE_URL.
resource "random_password" "db" {
  length  = 24
  special = false
}

resource "aws_db_subnet_group" "main" {
  name       = "${var.project}-db-subnets"
  subnet_ids = aws_subnet.private[*].id
}

resource "aws_db_instance" "main" {
  identifier     = "${var.project}-db"
  engine         = "postgres"
  engine_version = "17"
  instance_class = var.db_instance_class

  allocated_storage = 20
  storage_type      = "gp3"
  storage_encrypted = true

  db_name  = "quiz"
  username = "quizadmin"
  password = random_password.db.result

  db_subnet_group_name   = aws_db_subnet_group.main.name
  vpc_security_group_ids = [aws_security_group.rds.id]
  publicly_accessible    = false

  # Demo một buổi: Single-AZ cho rẻ. Production nên bật Multi-AZ.
  multi_az = false

  backup_retention_period = 1
  apply_immediately       = true

  # Cho phép terraform destroy xóa sạch, không để lại snapshot tốn tiền.
  skip_final_snapshot = true
  deletion_protection = false
}
