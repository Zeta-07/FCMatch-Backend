/* global exports */
/** @param {import('node-pg-migrate').MigrationBuilder} pgm */
exports.up = (pgm) =>
  pgm.sql(`
  -- Índices secundarios aditivos justificados por EXPLAIN para consultas de detalle de partido
  -- y filtro de auditoría por tipo de recurso (incluyendo eventos con resource_id IS NULL).
  CREATE INDEX admin_safety_cases_match_idx
    ON fcmatch.admin_safety_cases (match_id)
    WHERE match_id IS NOT NULL;

  CREATE INDEX admin_audit_resource_type_occurred_idx
    ON fcmatch.admin_audit_events (resource_type, occurred_at DESC, id DESC);
`);

exports.down = () => {
  throw new Error(
    'Migración aditiva de índices administrativos: requiere gestión explícita hacia delante.',
  );
};
