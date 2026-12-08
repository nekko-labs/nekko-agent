import React, { useEffect } from 'react';

type Row = { key: string; content: React.ReactNode; exiting?: boolean };
type Props = { children: React.ReactNode; visible?: boolean };
type State = { input?: Props; rows: Row[] };

/** Keep only removed keys long enough to finish their visual exit. Live rows
 * keep their identity and receive the latest readings immediately. */
export class MonitorLiveRows extends React.Component<Props, State> {
  state: State = { rows: [] };

  static getDerivedStateFromProps(props: Props, state: State): State | null {
    if (props === state.input) return null;
    const rows: Row[] = React.Children.toArray(props.children).map((content, index) => ({
      key: String(React.isValidElement(content) ? content.key : index), content,
    }));
    if (props.visible !== false) {
      const live = new Set(rows.map((r) => r.key));
      state.rows.forEach((row, index) => {
        if (!live.has(row.key)) rows.splice(index, 0, row.exiting ? row : { ...row, exiting: true });
      });
    }
    return { input: props, rows };
  }

  private remove = (row: Row) => {
    // Match the exact departure: an item may have returned and left again.
    this.setState(({ rows }) => rows.includes(row) ? { rows: rows.filter((r) => r !== row) } : null);
  };

  render() {
    return this.state.rows.map((row) => <LiveRow key={row.key} row={row} remove={this.remove} />);
  }
}

function LiveRow({ row, remove }: { row: Row; remove: (row: Row) => void }) {
  useEffect(() => {
    if (!row.exiting) return;
    // Transition events don't fire in a hidden/suspended renderer or when a
    // row exits before its first paint. Bound its lifetime either way.
    const timer = window.setTimeout(() => remove(row), 220);
    return () => window.clearTimeout(timer);
  }, [row, remove]);

  return <div className="monitor-live-row" data-exiting={row.exiting || undefined} inert={row.exiting} aria-hidden={row.exiting}
    onTransitionEnd={(event) => {
      if (row.exiting && event.target === event.currentTarget && event.propertyName === 'opacity') remove(row);
    }}>
    <div className="monitor-live-row__clip">{row.content}</div>
  </div>;
}
