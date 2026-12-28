variable "aws_region" {
  description = "AWS region matching AWS_REGION in GitHub Actions"
  type        = string
  default     = "ap-southeast-2"
}

variable "app_name" {
  description = "Application name prefix for ECS, IAM, logs, and security group"
  type        = string
  default     = "wager"
}

variable "ecr_repository_name" {
  description = "ECR repository name matching ECR_REPOSITORY in GitHub Actions"
  type        = string
  default     = "go-repo"
}

variable "app_port" {
  description = "Container and host TCP port exposed by taskflow-go"
  type        = number
  default     = 8080
}

variable "image_uri" {
  description = "Full immutable ECR image URI injected by Stage 5 (TF_VAR_image_uri)"
  type        = string
}

variable "allowed_ingress_cidr" {
  description = "IPv4 CIDR allowed to reach the app port (e.g. YOUR_IP/32). Avoid 0.0.0.0/0 so Trivy AVD-AWS-0107 passes."
  type        = string

  validation {
    condition     = can(cidrhost(var.allowed_ingress_cidr, 0))
    error_message = "allowed_ingress_cidr must be a valid IPv4 CIDR block such as 203.0.113.10/32."
  }
}

variable "task_cpu" {
  description = "Fargate task CPU units (256 = 0.25 vCPU)"
  type        = number
  default     = 256
}

variable "task_memory" {
  description = "Fargate task memory in MiB"
  type        = number
  default     = 512
}
