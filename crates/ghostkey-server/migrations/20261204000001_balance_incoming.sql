-- Money on its way in from someone else (not change from the owner's own
-- send), as the last scan saw it. Shown on Activity until it confirms.
ALTER TABLE vaults ADD COLUMN balance_incoming_sat INTEGER;
