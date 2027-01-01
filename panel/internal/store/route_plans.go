package store

import (
	"database/sql"
	"fmt"
)

// --- Route plans ---

const routePlanSelectCols = `id, name, scope, COALESCE(subscription_id, ''), enabled, sort_order, created_at_unix, updated_at_unix`

func scanRoutePlan(row interface {
	Scan(dest ...any) error
}) (*RoutePlan, error) {
	var p RoutePlan
	var enabled int
	err := row.Scan(
		&p.ID, &p.Name, &p.Scope, &p.SubscriptionID,
		&enabled, &p.SortOrder, &p.CreatedAtUnix, &p.UpdatedAtUnix,
	)
	if err != nil {
		return nil, err
	}
	p.Enabled = enabled != 0
	p.Rules = []RoutePlanRule{}
	return &p, nil
}

// loadRoutePlanRules attaches enabled-and-disabled rules ordered by position.
func (s *Store) loadRoutePlanRules(p *RoutePlan) error {
	rows, err := s.db.Query(`
		SELECT plan_id, position, match_type, match_value, action,
			COALESCE(target_chain_id, ''), enabled
		FROM route_plan_rules WHERE plan_id = ? ORDER BY position`, p.ID)
	if err != nil {
		return fmt.Errorf("加载路由规则条目失败：%w", err)
	}
	defer rows.Close()
	p.Rules = []RoutePlanRule{}
	for rows.Next() {
		var rule RoutePlanRule
		var enabled int
		if err := rows.Scan(
			&rule.PlanID, &rule.Position, &rule.MatchType, &rule.MatchValue,
			&rule.Action, &rule.TargetChainID, &enabled,
		); err != nil {
			return fmt.Errorf("读取路由规则条目失败：%w", err)
		}
		rule.Enabled = enabled != 0
		p.Rules = append(p.Rules, rule)
	}
	return rows.Err()
}

func (s *Store) GetRoutePlan(id string) (*RoutePlan, error) {
	p, err := scanRoutePlan(s.db.QueryRow(
		`SELECT `+routePlanSelectCols+` FROM route_plans WHERE id = ?`, id))
	if err == sql.ErrNoRows {
		return nil, fmt.Errorf("路由规则不存在：%s", id)
	}
	if err != nil {
		return nil, fmt.Errorf("读取路由规则失败：%w", err)
	}
	if err := s.loadRoutePlanRules(p); err != nil {
		return nil, err
	}
	return p, nil
}

// ListRoutePlans returns all plans (rules attached), ordered by sort_order
// then creation time.
func (s *Store) ListRoutePlans() ([]RoutePlan, error) {
	rows, err := s.db.Query(`SELECT ` + routePlanSelectCols + `
		FROM route_plans ORDER BY sort_order ASC, created_at_unix ASC`)
	if err != nil {
		return nil, fmt.Errorf("查询路由规则列表失败：%w", err)
	}
	defer rows.Close()
	var out []RoutePlan
	for rows.Next() {
		p, err := scanRoutePlan(rows)
		if err != nil {
			return nil, fmt.Errorf("读取路由规则列表失败：%w", err)
		}
		out = append(out, *p)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if out == nil {
		out = []RoutePlan{}
	}
	for i := range out {
		if err := s.loadRoutePlanRules(&out[i]); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// ListEnabledGlobalRoutePlans returns enabled global-scope plans with only
// their enabled rules, in effective evaluation order.
func (s *Store) ListEnabledGlobalRoutePlans() ([]RoutePlan, error) {
	return s.listEnabledRoutePlans(`scope = 'global'`)
}

// ListEnabledSubscriptionRoutePlans returns the enabled subscription-scope
// plans owned by subID with only their enabled rules, in evaluation order.
// Ownership is the only binding: a plan applies to the subscription it
// belongs to.
func (s *Store) ListEnabledSubscriptionRoutePlans(subID string) ([]RoutePlan, error) {
	return s.listEnabledRoutePlans(`scope = 'subscription' AND subscription_id = ?`, subID)
}

func (s *Store) listEnabledRoutePlans(where string, args ...any) ([]RoutePlan, error) {
	rows, err := s.db.Query(`SELECT `+routePlanSelectCols+`
		FROM route_plans WHERE enabled = 1 AND `+where+`
		ORDER BY sort_order ASC, created_at_unix ASC`, args...)
	if err != nil {
		return nil, fmt.Errorf("查询路由规则失败：%w", err)
	}
	defer rows.Close()
	var out []RoutePlan
	for rows.Next() {
		p, err := scanRoutePlan(rows)
		if err != nil {
			return nil, fmt.Errorf("读取路由规则失败：%w", err)
		}
		out = append(out, *p)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range out {
		if err := s.loadRoutePlanRules(&out[i]); err != nil {
			return nil, err
		}
		enabled := out[i].Rules[:0]
		for _, rule := range out[i].Rules {
			if rule.Enabled {
				enabled = append(enabled, rule)
			}
		}
		out[i].Rules = enabled
	}
	return out, nil
}

// CreateRoutePlan inserts the plan and its rules atomically. Rule positions
// are rewritten sequentially following the slice order.
func (s *Store) CreateRoutePlan(p *RoutePlan) error {
	if p == nil {
		return fmt.Errorf("路由规则不能为空")
	}
	if p.ID == "" {
		p.ID = newID()
	}
	now := nowUnix()
	if p.CreatedAtUnix == 0 {
		p.CreatedAtUnix = now
	}
	p.UpdatedAtUnix = now
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.Exec(`
		INSERT INTO route_plans
			(id, name, scope, subscription_id, enabled, sort_order, created_at_unix, updated_at_unix)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		p.ID, p.Name, p.Scope, nullableID(p.SubscriptionID), boolToInt(p.Enabled),
		p.SortOrder, p.CreatedAtUnix, p.UpdatedAtUnix); err != nil {
		return fmt.Errorf("创建路由规则失败：%w", err)
	}
	if err := insertRoutePlanRules(tx, p.ID, p.Rules); err != nil {
		return err
	}
	return tx.Commit()
}

// UpdateRoutePlan replaces scalar plan fields; rules are managed separately
// via ReplaceRoutePlanRules.
func (s *Store) UpdateRoutePlan(p *RoutePlan) error {
	if p == nil || p.ID == "" {
		return fmt.Errorf("必须提供路由规则 ID")
	}
	p.UpdatedAtUnix = nowUnix()
	res, err := s.db.Exec(`
		UPDATE route_plans SET
			name = ?, scope = ?, subscription_id = ?, enabled = ?, sort_order = ?,
			updated_at_unix = ?
		WHERE id = ?`,
		p.Name, p.Scope, nullableID(p.SubscriptionID), boolToInt(p.Enabled),
		p.SortOrder, p.UpdatedAtUnix, p.ID)
	if err != nil {
		return fmt.Errorf("更新路由规则失败：%w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("路由规则不存在：%s", p.ID)
	}
	return nil
}

func (s *Store) DeleteRoutePlan(id string) error {
	res, err := s.db.Exec(`DELETE FROM route_plans WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("删除路由规则失败：%w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("路由规则不存在：%s", id)
	}
	return nil
}

// ReplaceRoutePlanRules atomically replaces all rules of a plan, resequencing
// positions to 0..n-1 following the slice order.
func (s *Store) ReplaceRoutePlanRules(planID string, rules []RoutePlanRule) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	res, err := tx.Exec(`UPDATE route_plans SET updated_at_unix = ? WHERE id = ?`, nowUnix(), planID)
	if err != nil {
		return fmt.Errorf("更新路由规则失败：%w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("路由规则不存在：%s", planID)
	}
	if _, err := tx.Exec(`DELETE FROM route_plan_rules WHERE plan_id = ?`, planID); err != nil {
		return fmt.Errorf("清空路由规则条目失败：%w", err)
	}
	if err := insertRoutePlanRules(tx, planID, rules); err != nil {
		return err
	}
	return tx.Commit()
}

func insertRoutePlanRules(tx *sql.Tx, planID string, rules []RoutePlanRule) error {
	for i, rule := range rules {
		if _, err := tx.Exec(`
			INSERT INTO route_plan_rules
				(plan_id, position, match_type, match_value, action, target_chain_id, enabled)
			VALUES (?, ?, ?, ?, ?, ?, ?)`,
			planID, i, rule.MatchType, rule.MatchValue, rule.Action,
			nullableID(rule.TargetChainID), boolToInt(rule.Enabled)); err != nil {
			return fmt.Errorf("保存路由规则第 %d 条规则失败：%w", i+1, err)
		}
	}
	return nil
}

// nullableID maps an empty reference to NULL so SQLite foreign keys (which
// reject ”) are only enforced for real references.
func nullableID(id string) any {
	if id == "" {
		return nil
	}
	return id
}

// migrateRoutePlanOwnership folds the legacy double binding of
// subscription-scope plans (plan.subscription_id for ownership plus
// subscriptions.route_plan_id for activation) into ownership alone, keeping
// what each subscription actually rendered:
//   - a plan bound by its owner stays as is;
//   - a plan bound only by other subscriptions moves to the first binder and
//     is copied for every further binder;
//   - a plan nobody bound never took effect and is disabled.
//
// It also clears target_chain_id on subscription-scope rules: there proxy
// always meant the client's node selector, never the chain.
// Runs once, recorded in store_migrations.
func (s *Store) migrateRoutePlanOwnership() error {
	const name = "route_plan_ownership"
	var done int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM store_migrations WHERE name = ?`, name).Scan(&done); err != nil {
		return fmt.Errorf("检查迁移记录失败：%w", err)
	}
	if done > 0 {
		return nil
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	type planRow struct{ id, name, owner string }
	rows, err := tx.Query(`SELECT id, name, COALESCE(subscription_id, '') FROM route_plans
		WHERE scope = 'subscription' ORDER BY created_at_unix, rowid`)
	if err != nil {
		return fmt.Errorf("迁移路由规则归属失败：%w", err)
	}
	var plans []planRow
	for rows.Next() {
		var p planRow
		if err := rows.Scan(&p.id, &p.name, &p.owner); err != nil {
			rows.Close()
			return err
		}
		plans = append(plans, p)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}

	for _, p := range plans {
		binderRows, err := tx.Query(`SELECT id, name FROM subscriptions WHERE route_plan_id = ?
			ORDER BY created_at_unix, rowid`, p.id)
		if err != nil {
			return fmt.Errorf("迁移路由规则归属失败：%w", err)
		}
		type binder struct{ id, name string }
		var binders []binder
		ownerBinds := false
		for binderRows.Next() {
			var b binder
			if err := binderRows.Scan(&b.id, &b.name); err != nil {
				binderRows.Close()
				return err
			}
			if b.id == p.owner {
				ownerBinds = true
				continue
			}
			binders = append(binders, b)
		}
		binderRows.Close()
		if err := binderRows.Err(); err != nil {
			return err
		}
		if !ownerBinds && len(binders) == 0 {
			if _, err := tx.Exec(`UPDATE route_plans SET enabled = 0 WHERE id = ?`, p.id); err != nil {
				return fmt.Errorf("停用未绑定的路由规则失败：%w", err)
			}
			continue
		}
		if !ownerBinds {
			if _, err := tx.Exec(`UPDATE route_plans SET subscription_id = ? WHERE id = ?`, binders[0].id, p.id); err != nil {
				return fmt.Errorf("迁移路由规则归属失败：%w", err)
			}
			binders = binders[1:]
		}
		for _, b := range binders {
			if err := copyRoutePlanTx(tx, p.id, p.name+" · "+b.name, b.id); err != nil {
				return err
			}
		}
	}

	stmts := []string{
		`UPDATE route_plan_rules SET target_chain_id = NULL
			WHERE plan_id IN (SELECT id FROM route_plans WHERE scope = 'subscription')`,
		`UPDATE subscriptions SET route_plan_id = '' WHERE route_plan_id != ''`,
	}
	for _, stmt := range stmts {
		if _, err := tx.Exec(stmt); err != nil {
			return fmt.Errorf("迁移路由规则归属失败：%w", err)
		}
	}
	if _, err := tx.Exec(`INSERT INTO store_migrations (name, applied_at_unix) VALUES (?, ?)`, name, nowUnix()); err != nil {
		return fmt.Errorf("记录迁移失败：%w", err)
	}
	return tx.Commit()
}

// copyRoutePlanTx duplicates a plan and its rules under a new owner. The name
// gets a numeric suffix when it collides (names are unique, case-insensitive).
func copyRoutePlanTx(tx *sql.Tx, srcID, name, ownerID string) error {
	unique := name
	for i := 2; ; i++ {
		var n int
		if err := tx.QueryRow(`SELECT COUNT(*) FROM route_plans WHERE name = ?`, unique).Scan(&n); err != nil {
			return err
		}
		if n == 0 {
			break
		}
		unique = fmt.Sprintf("%s (%d)", name, i)
	}
	id := newID()
	now := nowUnix()
	if _, err := tx.Exec(`INSERT INTO route_plans
			(id, name, scope, subscription_id, enabled, sort_order, created_at_unix, updated_at_unix)
		SELECT ?, ?, scope, ?, enabled, sort_order, ?, ?
		FROM route_plans WHERE id = ?`, id, unique, ownerID, now, now, srcID); err != nil {
		return fmt.Errorf("复制路由规则失败：%w", err)
	}
	if _, err := tx.Exec(`INSERT INTO route_plan_rules
			(plan_id, position, match_type, match_value, action, target_chain_id, enabled)
		SELECT ?, position, match_type, match_value, action, target_chain_id, enabled
		FROM route_plan_rules WHERE plan_id = ?`, id, srcID); err != nil {
		return fmt.Errorf("复制路由规则失败：%w", err)
	}
	return nil
}
