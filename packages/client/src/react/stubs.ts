// react-server build: hooks cannot run in a server component. Importing them is fine; calling one throws.
const notHere = (name: string) => (..._args: unknown[]): never => {
  throw new Error(`${name} is not available in a server component`);
};

export const useCustomer = notHere('useCustomer');
export const useClient = notHere('useClient');
export const useSignIn = notHere('useSignIn');
export const useSignOut = notHere('useSignOut');
export const useAction = notHere('useAction');
export const useActionRunner = notHere('useActionRunner');
