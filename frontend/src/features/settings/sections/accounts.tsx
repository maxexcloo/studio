import Groups from "./groups";
import Users from "./users";

/** Accounts: who uses Studio, then the groups that set what each may use. */
export default function Accounts() {
  return (
    <>
      <Users />
      <Groups />
    </>
  );
}
