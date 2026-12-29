/** Rolling mechanical digits: each digit column slides to its value; text stays aligned from the right. */
interface OdometerProps {
  value: number;
  format: (v: number) => string;
  className?: string;
  style?: React.CSSProperties;
}

const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

export function Odometer({ value, format, className = '', style }: OdometerProps) {
  const text = format(value);
  const chars = [...text];
  return (
    <span className={`num inline-flex whitespace-pre ${className}`} style={style}>
      <span className="sr-only">{text}</span>
      {chars.map((ch, i) => {
        const key = chars.length - i;
        if (ch >= '0' && ch <= '9') {
          return (
            <span key={key} className="odo-digit" aria-hidden="true">
              <span className="odo-strip" style={{ transform: `translateY(${-Number(ch) * 10}%)` }}>
                {DIGITS.map((d) => (
                  <span key={d}>{d}</span>
                ))}
              </span>
            </span>
          );
        }
        return (
          <span key={key} aria-hidden="true" className="inline-block h-[1.2em] leading-[1.2em]">
            {ch}
          </span>
        );
      })}
    </span>
  );
}
