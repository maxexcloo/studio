import { ago, dateTime } from "../../lib/format";

/** When a post or comment was made, as its age, with the date and time on hover. */
export const Posted = (props: { created: number }) => (
  <time
    class="shrink-0"
    datetime={new Date(props.created * 1000).toISOString()}
    title={dateTime(props.created * 1000)}
  >
    {ago(props.created * 1000)}
  </time>
);
