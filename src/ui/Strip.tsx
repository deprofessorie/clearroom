import type { DocJob } from '../core/types'
import { strings } from '../strings/en'
import './Strip.css'

type StripProps = {
  jobs: DocJob[]
  activeId: string | null
  thumbs: Readonly<Record<string, string>>
  dirtyIds: ReadonlySet<string>
  onSelect: (id: string) => void
  onRemove: (id: string) => void
}

export function Strip({ jobs, activeId, thumbs, dirtyIds, onSelect, onRemove }: StripProps) {
  return (
    <ul className="strip__list">
      {jobs.map((job) => (
        <li key={job.id} data-dirty={dirtyIds.has(job.id) ? 'true' : 'false'} className="strip__item">
          <button
            type="button"
            className="strip__select"
            aria-label={job.file.name}
            aria-current={job.id === activeId ? 'true' : undefined}
            onClick={() => onSelect(job.id)}
          >
            {thumbs[job.id] ? <img src={thumbs[job.id]} alt="" className="strip__thumb" /> : null}
            <span className="strip__name">{job.file.name}</span>
          </button>
          <button
            type="button"
            className="strip__remove"
            aria-label={`${strings.removeJob} ${job.file.name}`}
            onClick={() => onRemove(job.id)}
          >
            {strings.removeJob}
          </button>
        </li>
      ))}
    </ul>
  )
}