-- Donnees purement fictives pour verifier les relations et le catalogue.
SET ROLE orders_svc;
INSERT INTO orders.customers (name, email) VALUES
('Client Test A', 'client-a@example.invalid'),
('Client Test B', 'client-b@example.invalid');
RESET ROLE;

SET ROLE inventory_svc;
INSERT INTO inventory.warehouses (name, capacity_units) VALUES
('Entrepot Paris', 1000),
('Entrepot Lyon', 700);
INSERT INTO inventory.stock (product_id, warehouse_id, quantity) VALUES
(101, 1, 25),
(102, 1, 12),
(103, 2, 40);
RESET ROLE;

SET ROLE auth_svc;
INSERT INTO auth.roles (name) VALUES
('admin'), ('catalog_manager'), ('analyst'), ('logistics'), ('service_account');
RESET ROLE;
