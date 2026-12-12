-- =====================================================================
-- 智居 Copilot · 智慧社区 Multi-Agent 数据库初始化脚本 (MySQL 8.0+)
-- 包含：1. 社区业务表  2. 多会话三层记忆表  3. 父子分块 RAG 表  4. HITL 审批表
-- =====================================================================

CREATE DATABASE IF NOT EXISTS smart_community_agent
  DEFAULT CHARACTER SET utf8mb4
  DEFAULT COLLATE utf8mb4_unicode_ci;

USE smart_community_agent;

-- ---------------------------------------------------------------------
-- 1. 社区核心业务表（与智慧社区物业平台无缝对齐）
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS residents (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  user_id VARCHAR(64) NOT NULL UNIQUE COMMENT '业务用户唯一标识',
  name VARCHAR(64) NOT NULL COMMENT '业主姓名',
  phone VARCHAR(32) NOT NULL COMMENT '联系电话',
  building VARCHAR(32) NOT NULL COMMENT '楼栋，如 3栋',
  unit VARCHAR(32) NOT NULL COMMENT '单元，如 2单元',
  room_no VARCHAR(32) NOT NULL COMMENT '房号，如 502',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) COMMENT='业主与房屋绑定表';

CREATE TABLE IF NOT EXISTS announcements (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  title VARCHAR(128) NOT NULL COMMENT '公告标题',
  category VARCHAR(32) NOT NULL COMMENT '分类：停水停电/缴费通知/社区活动/安全提示',
  content TEXT NOT NULL COMMENT '公告正文',
  published_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_ann_cat_time (category, published_at)
) COMMENT='社区公告表';

CREATE TABLE IF NOT EXISTS property_bills (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  user_id VARCHAR(64) NOT NULL COMMENT '业主 user_id',
  billing_month VARCHAR(16) NOT NULL COMMENT '账期，如 2026-12',
  fee_type VARCHAR(32) NOT NULL COMMENT '费用类型：物业费/车位费/水费代收',
  amount DECIMAL(10, 2) NOT NULL COMMENT '金额（元）',
  status ENUM('unpaid', 'paid', 'overdue') NOT NULL DEFAULT 'unpaid' COMMENT '缴费状态',
  due_date DATE NOT NULL COMMENT '截止日期',
  INDEX idx_bill_user_month (user_id, billing_month)
) COMMENT='物业账单表';

CREATE TABLE IF NOT EXISTS repair_orders (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  order_no VARCHAR(64) NOT NULL UNIQUE COMMENT '工单编号',
  user_id VARCHAR(64) NOT NULL COMMENT '报修业主 user_id',
  category VARCHAR(32) NOT NULL COMMENT '报修类别：水电/门禁/电梯/公区设施',
  location VARCHAR(128) NOT NULL COMMENT '故障位置',
  description TEXT NOT NULL COMMENT '故障描述',
  urgency ENUM('normal', 'urgent') NOT NULL DEFAULT 'normal' COMMENT '紧急程度',
  status ENUM('pending', 'processing', 'replied', 'closed') NOT NULL DEFAULT 'pending' COMMENT '4态工单闭环',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_repair_user_status (user_id, status)
) COMMENT='报修工单表';

CREATE TABLE IF NOT EXISTS complaints (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  complaint_no VARCHAR(64) NOT NULL UNIQUE COMMENT '投诉编号',
  user_id VARCHAR(64) NOT NULL COMMENT '投诉业主 user_id',
  category VARCHAR(32) NOT NULL COMMENT '分类：噪音/停车/卫生/服务态度',
  content TEXT NOT NULL COMMENT '投诉内容',
  status ENUM('pending', 'processing', 'replied', 'closed') NOT NULL DEFAULT 'pending' COMMENT '4态闭环：待受理/处理中/已回复/已关闭',
  reply TEXT NULL COMMENT '物业回复',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_complaint_user_status (user_id, status)
) COMMENT='投诉建议表';

-- ---------------------------------------------------------------------
-- 2. 多会话三层记忆表（升级原版单会话缺陷）
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS chat_sessions (
  session_id VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(64) NOT NULL,
  title VARCHAR(128) NOT NULL DEFAULT '新对话',
  summary TEXT NULL COMMENT '超长历史摘要压缩',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_session_user (user_id, updated_at)
) COMMENT='对话会话表';

CREATE TABLE IF NOT EXISTS short_term_messages (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  session_id VARCHAR(64) NOT NULL,
  role ENUM('user', 'assistant', 'system') NOT NULL,
  content TEXT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_msg_session_time (session_id, id)
) COMMENT='短期对话消息表';

CREATE TABLE IF NOT EXISTS user_profiles (
  user_id VARCHAR(64) NOT NULL,
  profile_key VARCHAR(64) NOT NULL COMMENT '偏好键，如 preferred_visit_time / contact_method',
  profile_value VARCHAR(255) NOT NULL COMMENT '偏好值',
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, profile_key)
) COMMENT='长期用户偏好记忆表';

CREATE TABLE IF NOT EXISTS entity_history (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  session_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  intent_type VARCHAR(32) NOT NULL,
  entities_json JSON NOT NULL COMMENT '提取出的楼栋/账期/工单号等结构化实体',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_entity_session (session_id, created_at)
) COMMENT='任务实体历史表';

-- ---------------------------------------------------------------------
-- 3. 父子分块 RAG 父块表（子块向量存于 Qdrant，通过 parent_id 关联）
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS rag_parent_chunks (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  doc_title VARCHAR(128) NOT NULL COMMENT '文档标题，如《小区装修管理办法》',
  category VARCHAR(32) NOT NULL COMMENT '知识分类：装修管理/停车规则/缴费标准/报修范围/安全规范',
  section_title VARCHAR(128) NULL COMMENT '章节标题',
  content TEXT NOT NULL COMMENT '完整父块内容（800-1200字）',
  source_file VARCHAR(255) NULL COMMENT '源文件路径',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_rag_category (category)
) COMMENT='RAG 父块原文表';

-- ---------------------------------------------------------------------
-- 4. 写操作人工确认（HITL）审批记录表
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS tool_approvals (
  approval_id VARCHAR(64) PRIMARY KEY,
  session_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  agent_name VARCHAR(64) NOT NULL,
  tool_name VARCHAR(64) NOT NULL,
  args_json JSON NOT NULL COMMENT '待确认的工具参数',
  summary VARCHAR(255) NOT NULL COMMENT '展示给用户的人类可读确认摘要',
  status ENUM('pending', 'approved', 'rejected', 'expired') NOT NULL DEFAULT 'pending',
  result_json JSON NULL COMMENT '确认执行后的工具返回结果',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_approval_session_status (session_id, status)
) COMMENT='写操作人工确认记录表';
