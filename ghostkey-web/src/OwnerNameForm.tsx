import { useState } from "react";
import { ApiError } from "./api";
import { OWNER_NAME_MAX, cleanOwnerName, saveOwnerName } from "./ownerName";
import { Button, Field, InlineAlert } from "./ui";

/** Your name as your heirs know you. Every message to them uses it. */
export function OwnerNameForm({
  initial,
  ownerEmail,
  onSaved,
  saveLabel = "Save",
}: {
  initial: string;
  ownerEmail: string;
  onSaved: (name: string) => void;
  saveLabel?: string;
}) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    setError(null);
    const clean = cleanOwnerName(name);
    if (clean.length > OWNER_NAME_MAX) {
      setError(`Keep it to ${OWNER_NAME_MAX} characters.`);
      return;
    }
    setBusy(true);
    try {
      await saveOwnerName(clean, ownerEmail);
      onSaved(clean);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't save it. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Field label="Your name, as your heirs know you" htmlFor="owner-name">
        <input
          id="owner-name"
          className="input"
          value={name}
          maxLength={OWNER_NAME_MAX + 10}
          autoComplete="nickname"
          placeholder="Mum, Uncle Tayo, Sam"
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
        />
      </Field>
      <p className="m-0 text-sm text-muted">Messages to them say this instead of "someone close to you".</p>
      {error ? (
        <div className="mt-4">
          <InlineAlert tone="alarm">{error}</InlineAlert>
        </div>
      ) : null}
      <Button type="submit" className="mt-8 w-full" size="lg" loading={busy} data-testid="owner-name-save">
        {saveLabel}
      </Button>
    </form>
  );
}
