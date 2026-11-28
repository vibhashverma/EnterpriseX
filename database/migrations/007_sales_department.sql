-- 007 sales orders carry a department so department-scoped sales users can be authorized on them
ALTER TABLE sales.sales_orders ADD COLUMN department_id uuid REFERENCES platform.departments;
UPDATE sales.sales_orders SET department_id = (SELECT d.id FROM platform.departments d WHERE d.branch_id = sales.sales_orders.branch_id ORDER BY d.code LIMIT 1) WHERE department_id IS NULL;
ALTER TABLE sales.sales_orders ALTER COLUMN department_id SET NOT NULL;
