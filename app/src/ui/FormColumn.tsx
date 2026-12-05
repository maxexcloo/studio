// Forms inside a split view's open column, where the column sets the inset that aligns its rows
// with the page title. Forms elsewhere, such as a pushed page on desktop, inset themselves.
import { createContext } from "react";

export const FormColumn = createContext(false);
