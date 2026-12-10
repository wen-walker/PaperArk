import { useRef, type ComponentPropsWithoutRef, type RefObject } from "react";

interface Props extends Pick<ComponentPropsWithoutRef<"input">, "autoFocus" | "className" | "id" | "onKeyDown"> {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  inputRef?: RefObject<HTMLInputElement | null>;
}

export function ClearableSearchInput({ value, onChange, placeholder, inputRef, ...inputProps }: Props) {
  const localRef = useRef<HTMLInputElement>(null);
  const ref = inputRef ?? localRef;

  return (
    <span className="clearable-search">
      <input
        {...inputProps}
        ref={ref}
        type="text"
        role="searchbox"
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {value !== "" && (
        <button
          type="button"
          className="search-clear-button"
          aria-label="清空搜索"
          title="清空搜索"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            onChange("");
            ref.current?.focus();
          }}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="m4 4 8 8m0-8-8 8" />
          </svg>
        </button>
      )}
    </span>
  );
}
