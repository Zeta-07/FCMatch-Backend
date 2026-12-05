/* global exports */
exports.up = (pgm) =>
  pgm.sql(`
  ALTER TABLE fcmatch.tournaments ADD COLUMN publication_mode text NOT NULL DEFAULT 'legacy'
    CHECK(publication_mode IN ('legacy','explicit'));
`);
exports.down = () => {
  throw new Error(
    'La intención persistida de publicación se conserva; no se admite Down automático.',
  );
};
