type LoadMoreButtonProps = {
  loading: boolean;
  label: string;
  onClick: () => void;
};

export function LoadMoreButton({ loading, label, onClick }: LoadMoreButtonProps) {
  return (
    <button
      className="button button-secondary"
      type="button"
      disabled={loading}
      onClick={onClick}
    >
      {loading ? "Carregando…" : label}
    </button>
  );
}
