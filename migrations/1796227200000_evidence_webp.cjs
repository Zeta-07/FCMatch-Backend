/* global exports */
exports.up = (pgm) =>
  pgm.sql(`
  ALTER TABLE fcmatch.evidence_files
    DROP CONSTRAINT evidence_files_content_type_check;
  ALTER TABLE fcmatch.evidence_files
    ADD CONSTRAINT evidence_files_content_type_check
    CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp'));
`);
exports.down = () => {
  throw new Error(
    'No se permite retirar WebP ni perder evidencias existentes.',
  );
};
