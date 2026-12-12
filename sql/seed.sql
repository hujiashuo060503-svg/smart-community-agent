USE smart_community_agent;

INSERT INTO residents (user_id, name, phone, building, unit, room_no)
VALUES
  ('u_1001', '林晓峰', '138-0013-8001', '3栋', '2单元', '502'),
  ('u_1002', '张明', '138-0000-1234', '5栋', '1单元', '1201')
ON DUPLICATE KEY UPDATE name = VALUES(name);

INSERT INTO announcements (title, category, content, published_at)
VALUES
  ('关于3栋二次供水管道清洗停水通知', '停水停电', '因小区3栋二次供水蓄水池定期清洗消毒，将于2026年12月15日（周二）09:00-16:00暂停供水，请各位业主提前储水。', '2026-12-10 09:00:00'),
  ('2026年冬季地库充电桩安全管理通知', '安全提示', '严禁电动自行车进入电梯及楼道停放充电，地库B区新增20个智能充电位已正式投入使用。', '2026-12-08 14:30:00');

INSERT INTO property_bills (user_id, billing_month, fee_type, amount, status, due_date)
VALUES
  ('u_1001', '2026-11', '物业费', 268.50, 'paid', '2026-11-30'),
  ('u_1001', '2026-12', '物业费', 268.50, 'unpaid', '2026-12-31'),
  ('u_1001', '2026-12', '车位费', 300.00, 'unpaid', '2026-12-31');

INSERT INTO repair_orders (order_no, user_id, category, location, description, urgency, status)
VALUES
  ('RP20261209001', 'u_1001', '门禁', '3栋2单元一楼大厅', '单元门刷卡感应偶发失灵', 'normal', 'processing')
ON DUPLICATE KEY UPDATE status = VALUES(status);

INSERT INTO rag_parent_chunks (doc_title, category, section_title, content, source_file)
VALUES
  ('《智慧社区装饰装修管理办法》', '装修管理', '第三条 施工时间规定',
   '为保障全体业主正常休息，小区内产生噪声的装饰装修施工时间严格限定为：工作日（周一至周五）上午 08:30-12:00、下午 14:00-18:00。周末及国家法定节假日全天禁止进行敲打、电钻等产生噪音的施工作业，仅允许进行无噪音的刷漆、贴壁纸等静音工序。违规施工经劝阻无效的，物业将暂扣施工出入证并上报城管执法部门。',
   'policies/decoration_rules.md'),
  ('《智慧社区物业报修服务标准》', '报修范围', '第二条 响应时效与收费说明',
   '公区设施（单元门禁、电梯、楼道照明、公共管道）维修完全免费，急修项目（爆管、停电、电梯困人）15分钟内到场，普通报修2小时内响应、24小时内修复。户内自用部位维修由业主自行承担材料费，物业仅按公示标准收取基础人工费，维修前须向业主出示价目表并经确认。',
   'policies/repair_standards.md');
