output "ecr_repository_uri" {
  # Public ECR exports repository_uri (not repository_url)
  value = aws_ecrpublic_repository.app.repository_uri
}

output "ecs_cluster_name" {
  description = "ECS cluster name read by Stage 5.2"
  value       = aws_ecs_cluster.main.name
}

output "ecs_service_name" {
  description = "ECS service name read by Stage 5.2"
  value       = aws_ecs_service.app.name
}

output "cloudwatch_log_group" {
  description = "CloudWatch Logs group for container stdout/stderr"
  value       = aws_cloudwatch_log_group.app.name
}
