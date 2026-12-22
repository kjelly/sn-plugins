export const sample = `> sn-yearly-planner:v1 year=2030 timezone=Etc/UTC week-start=MO

# 2030 年度計畫

## 年度目標
- 發布操作手冊 \`@yp-goal(id=g1;period=2030;target=12;unit=章)\`
  - 方法：每月完成一章
  - 資源：每週可用兩小時

## 週計畫
### 2030-01-07
- 本週完成第一節 \`@yp-week(start=2030-01-07;capacity=120;goal=g1)\`
- 方法：先列大綱，再校對
- 資源：兩次專注時段
- 回顧：待填寫

## 固定任務規則
- 校對草稿 \`@yp-rule(id=r_11111111-1111-4111-8111-111111111111;freq=WEEKLY;interval=1;byday=MO,WE;slot=AM;anchor=2030-01-07;from=2030-01-07;goal=g1;est=30)\`

## 單次任務
- [ ] 建立大綱 \`@yp-once(id=o_22222222-2222-4222-8222-222222222222;date=2030-01-08;slot=PM;goal=g1;est=45)\`
  - 保留這段補充說明與子清單。

## 實例狀態與例外
- \`@yp-occ(rule=r_11111111-1111-4111-8111-111111111111;on=2030-01-07;state=done;completed=2030-01-07;actual=25)\`

## 年度回顧
- 保留有效的方法與下年度調整方向。`;
