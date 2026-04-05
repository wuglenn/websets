import { useRef, useState } from 'react'
import { Plus, X } from 'lucide-react'

import { cn } from '../lib/cn'

type EditableListProps = {
  label: string
  items: string[]
  onChange: (items: string[]) => void
  placeholder: string
  disabled?: boolean
}

export function EditableList({
  label,
  items,
  onChange,
  placeholder,
  disabled,
}: EditableListProps) {
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const autoResize = (el: HTMLTextAreaElement | null) => {
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }

  const add = () => {
    const trimmed = draft.trim()
    if (!trimmed) return
    onChange([...items, trimmed])
    setDraft('')
    inputRef.current?.focus()
  }

  const remove = (index: number) => onChange(items.filter((_, itemIndex) => itemIndex !== index))

  const update = (index: number, value: string) => {
    const updated = [...items]
    updated[index] = value
    onChange(updated)
  }

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-[10px] font-semibold uppercase tracking-wider text-gray-400">
        {label}
      </span>

      {items.map((item, index) => (
        <div key={index} className="group flex items-start gap-1.5">
          <textarea
            ref={autoResize}
            rows={1}
            value={item}
            disabled={disabled}
            onChange={(event) => {
              autoResize(event.currentTarget)
              update(index, event.target.value)
            }}
            onInput={(event) => autoResize(event.currentTarget)}
            className={cn(
              'flex-1 resize-none overflow-hidden rounded border border-gray-200 bg-white px-2 py-1.5',
              'text-[12px] text-gray-700 leading-snug',
              'focus:outline-none focus:ring-1 focus:ring-gray-300',
              'disabled:cursor-not-allowed disabled:opacity-50',
            )}
          />
          {!disabled && (
            <button
              onClick={() => remove(index)}
              className="mt-[3px] flex-shrink-0 text-gray-300 opacity-0 transition-colors group-hover:opacity-100 hover:text-red-400"
            >
              <X className="size-3" />
            </button>
          )}
        </div>
      ))}

      {!disabled && (
        <div className="flex items-center gap-1">
          <input
            ref={inputRef}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                add()
              }
            }}
            placeholder={placeholder}
            className={cn(
              'flex-1 rounded border border-dashed border-gray-200 bg-transparent px-2 py-1',
              'text-[12px] text-gray-600 placeholder-gray-300',
              'focus:border-gray-300 focus:outline-none',
            )}
          />
          <button
            onClick={add}
            disabled={!draft.trim()}
            className="flex-shrink-0 text-gray-300 transition-colors hover:text-gray-600 disabled:opacity-0"
          >
            <Plus className="size-3.5" />
          </button>
        </div>
      )}
    </div>
  )
}
