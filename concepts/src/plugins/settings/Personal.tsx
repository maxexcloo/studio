// Personal settings. Switches and menus apply at once; text saves with an explicit Save.
import { useState } from "react";

import {
  Button,
  Field,
  FormGroup,
  FormRow,
  Menu,
  State,
  Switch,
  Table,
  type TableColumn,
} from "@/kit";
import { Confirm } from "@/plugins/library/Confirm";
import { editActions, Frame, Page } from "@/plugins/library/frame";
import { usePlugins } from "@/plugins/library/store";

/** A row whose value is picked from a menu, applied immediately. */
export function Choice({
  label,
  onChange,
  options,
  value,
}: {
  label: string;
  onChange: (value: string) => void;
  options: string[];
  value: string;
}) {
  return (
    <FormRow label={label}>
      <Menu
        actions={options.map((option) => ({
          icon: option === value ? "check" : undefined,
          id: option,
          label: option,
        }))}
        onAction={onChange}
      >
        <Button variant="plain">{value}</Button>
      </Menu>
    </FormRow>
  );
}

export function Account() {
  const plugins = usePlugins();
  const [saved, setSaved] = useState({ email: "max@example.com", name: "Max" });
  const [profile, setProfile] = useState(saved);
  const [password, setPassword] = useState<string>();
  const [token, setToken] = useState(false);
  const dirty = profile.name !== saved.name || profile.email !== saved.email;

  if (password !== undefined)
    return (
      <Frame
        title="Change Password"
        {...editActions(
          password.length >= 8,
          () => setPassword(undefined),
          () => setPassword(undefined),
        )}
      >
        <Page>
          <Field label="Current Password" type="password" />
          <Field
            description="At least 8 characters."
            label="New Password"
            onChange={setPassword}
            type="password"
            value={password}
          />
        </Page>
      </Frame>
    );

  return (
    <Frame title="Account">
      <Page>
        <Field
          label="Display Name"
          onChange={(name) => setProfile({ ...profile, name })}
          value={profile.name}
        />
        <Field
          label="Email"
          onChange={(email) => setProfile({ ...profile, email })}
          type="email"
          value={profile.email}
        />
        {dirty && (
          <Button onPress={() => setSaved(profile)} variant="primary" wide>
            Save Changes
          </Button>
        )}
        <FormGroup footer="Single sign-on is set by your administrator." title="Sign-In">
          <FormRow label="Method">Single Sign-On</FormRow>
          <FormRow label="Change Password" onPress={() => setPassword("")} />
        </FormGroup>
        {plugins.has("mcp") && (
          <FormGroup footer="From the MCP plugin. Anyone with the token acts as you." title="MCP">
            <FormRow detail="https://studio.example.com/mcp" label="Endpoint">
              <Button variant="plain">Copy</Button>
            </FormRow>
            <FormRow detail={token ? "stk_4f9c…e21a" : "Hidden"} label="Personal Token">
              <Button onPress={() => setToken(!token)} variant="plain">
                {token ? "Hide" : "Show"}
              </Button>
            </FormRow>
            <FormRow label="Copy Token">
              <Button variant="plain">Copy</Button>
            </FormRow>
            <FormRow label="Copy URL With Token">
              <Button variant="plain">Copy</Button>
            </FormRow>
            <FormRow label="Rotate Token">
              <Button variant="plain">Rotate</Button>
            </FormRow>
          </FormGroup>
        )}
        {plugins.has("mcp") && (
          <Confirm
            action="Revoke Token"
            description="Tools using it stop working until you make a new one."
            onConfirm={() => setToken(false)}
            subject="Personal Token"
          />
        )}
        <Confirm
          action="Sign Out"
          description="You can sign back in with single sign-on."
          onConfirm={() => undefined}
          subject="Max"
        />
      </Page>
    </Frame>
  );
}

export function Appearance() {
  const [theme, setTheme] = useState("System");
  const [layout, setLayout] = useState("Comfortable");
  return (
    <Frame title="Appearance">
      <Page>
        <FormGroup footer="Applies immediately on this device.">
          <Choice
            label="Theme"
            onChange={setTheme}
            options={["System", "Light", "Dark"]}
            value={theme}
          />
          <Choice
            label="Gallery Layout"
            onChange={setLayout}
            options={["Comfortable", "Compact"]}
            value={layout}
          />
        </FormGroup>
      </Page>
    </Frame>
  );
}

export function Taste() {
  const [learnt, setLearnt] = useState(true);
  return (
    <Frame title="Taste">
      <Page>
        {learnt ? (
          <FormGroup
            footer="Written from your ratings; Dream and suggestions use it."
            title="Learnt From Your Ratings"
          >
            <FormRow
              detail="You keep warm, low-sun scenes with film grain and quiet subjects; you skip busy neon and heavy symmetry."
              label="Reflection"
            />
            <FormRow label="Ratings">412</FormRow>
            <FormRow label="Refresh Reflection">
              <Button variant="plain">Refresh</Button>
            </FormRow>
          </FormGroup>
        ) : (
          <State
            description="Rate a few results and Studio writes what it learns here."
            kind="empty"
            title="Nothing Learnt Yet"
          />
        )}
        <FormGroup title="Usage Statistics">
          <FormRow label="Images This Month">1,284</FormRow>
          <FormRow label="Videos This Month">96</FormRow>
          <FormRow label="Most Used Model">Aurora XL</FormRow>
        </FormGroup>
        {learnt && (
          <Confirm
            action="Reset Taste"
            description="Forgets everything learnt from your ratings. Ratings stay."
            onConfirm={() => setLearnt(false)}
            subject="Taste"
          />
        )}
      </Page>
    </Frame>
  );
}

export function Dream() {
  const [options, setOptions] = useState({ night: true, taste: true, video: false });
  return (
    <Frame title="Dream">
      <Page>
        <FormGroup
          footer="Dream makes new work from your taste while you are away."
          title="Preferences"
        >
          <Switch
            isSelected={options.taste}
            label="Follow My Taste"
            onChange={(taste) => setOptions({ ...options, taste })}
          />
          <Switch
            isSelected={options.video}
            label="Include Video"
            onChange={(video) => setOptions({ ...options, video })}
          />
          <Switch
            isSelected={options.night}
            label="Only Overnight"
            onChange={(night) => setOptions({ ...options, night })}
          />
        </FormGroup>
      </Page>
    </Frame>
  );
}

export function Notifications() {
  const [options, setOptions] = useState({ badge: true, dream: false, finished: true });
  return (
    <Frame title="Notifications">
      <Page>
        <FormGroup footer="Push needs Studio installed on the Home Screen." title="Push">
          <Switch
            isSelected={options.finished}
            label="Finished Work"
            onChange={(finished) => setOptions({ ...options, finished })}
          />
          <Switch
            isSelected={options.dream}
            label="Dream Results"
            onChange={(dream) => setOptions({ ...options, dream })}
          />
          <Switch
            isSelected={options.badge}
            label="Badge Count"
            onChange={(badge) => setOptions({ ...options, badge })}
          />
        </FormGroup>
      </Page>
    </Frame>
  );
}

type Shortcut = { action: string; id: string; keys: string };
const SHORTCUTS: Shortcut[] = [
  { action: "Previous or next space", id: "spaces", keys: "[ ]" },
  { action: "Send prompt", id: "send", keys: "Enter" },
  { action: "Close sheet or viewer", id: "close", keys: "Esc" },
  { action: "Rate up or down", id: "rate", keys: "↑ ↓" },
];
const SHORTCUT_COLUMNS: TableColumn<Shortcut>[] = [
  { id: "action", isRowHeader: true, label: "Action" },
  { align: "end", id: "keys", label: "Keys" },
];

export function Shortcuts() {
  return (
    <Frame title="Keyboard Shortcuts">
      <Page>
        <Table columns={SHORTCUT_COLUMNS} label="Keyboard Shortcuts" rows={SHORTCUTS} />
      </Page>
    </Frame>
  );
}
