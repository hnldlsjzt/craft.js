import { act, render, screen } from '@testing-library/react';
import React from 'react';

import { Editor } from '../../editor/Editor';
import { useEditor } from '../../hooks/useEditor';
import { useNode } from '../../hooks/useNode';
import {
  NodeRenderErrorFallbackProps,
  NodeRenderErrorPayload,
  NodeRenderRecoverPayload,
} from '../../interfaces';
import { Element } from '../../nodes/Element';
import { Frame } from '../Frame';

const Container = ({ children }: { children?: React.ReactNode }) => {
  const {
    connectors: { connect, drag },
  } = useNode();
  return (
    <div
      ref={(el) => {
        if (el) connect(drag(el));
      }}
      data-testid="container"
    >
      {children}
    </div>
  );
};

const Sibling = ({ label }: { label: string }) => {
  const {
    connectors: { connect, drag },
  } = useNode();
  return (
    <div
      ref={(el) => {
        if (el) connect(drag(el));
      }}
      data-testid="sibling"
    >
      {label}
    </div>
  );
};

const FlakyChart = ({
  broken = false,
  errorText = 'chart exploded',
  label = 'healthy chart',
}: {
  broken?: boolean;
  errorText?: string;
  label?: string;
}) => {
  const {
    connectors: { connect, drag },
  } = useNode();
  if (broken) {
    throw new Error(errorText);
  }
  return (
    <div
      ref={(el) => {
        if (el) connect(drag(el));
      }}
      data-testid="flaky-chart"
    >
      {label}
    </div>
  );
};

let editorActions: any = null;
let editorQuery: any = null;

const EditorBridge = () => {
  const { actions, query } = useEditor();
  editorActions = actions;
  editorQuery = query;
  return null;
};

const findNodeIdByName = (name: string): string => {
  const nodes = editorQuery.getNodes();
  const entry = Object.entries(nodes).find(
    ([, n]: [string, any]) => n?.data?.name === name
  );
  if (!entry) throw new Error(`Node ${name} not found`);
  return entry[0];
};

describe('NodeRenderErrorBoundary (built-in node isolation & auto-recovery)', () => {
  let consoleErrorSpy: jest.SpyInstance;

  beforeEach(() => {
    editorActions = null;
    editorQuery = null;
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it('isolates a throwing node on a bare <Editor> without crashing parent or siblings', () => {
    render(
      <Editor resolver={{ Container, Sibling, FlakyChart }}>
        <Frame>
          <Element is={Container} canvas>
            <Sibling label="alive-sibling" />
            <FlakyChart broken errorText="bad option" />
          </Element>
        </Frame>
      </Editor>
    );

    expect(screen.getByTestId('sibling').textContent).toBe('alive-sibling');
    expect(screen.queryByTestId('flaky-chart')).toBeNull();
    expect(screen.getByText('Component render error')).toBeTruthy();
  });

  it('auto-recovers when setProp fixes the broken node and notifies onRenderError / onRenderRecover', () => {
    const errors: NodeRenderErrorPayload[] = [];
    const recoveries: NodeRenderRecoverPayload[] = [];

    const CustomFallback = ({
      nodeId,
      error,
      phase,
      connectors,
    }: NodeRenderErrorFallbackProps) => (
      <div
        ref={(el) => {
          if (el) connectors.connect(connectors.drag(el));
        }}
        data-testid="custom-fallback"
        data-phase={phase}
        data-node={nodeId}
      >
        fallback: {error.message}
      </div>
    );

    const Shell = ({ render: inner }: { render: React.ReactElement }) => (
      <div data-testid="shell-wrapper">{inner}</div>
    );

    render(
      <Editor
        resolver={{ Container, Sibling, FlakyChart }}
        onRender={Shell}
        renderErrorFallback={CustomFallback}
        onRenderError={(payload) => errors.push(payload)}
        onRenderRecover={(payload) => recoveries.push(payload)}
      >
        <EditorBridge />
        <Frame>
          <Element is={Container} canvas>
            <Sibling label="still-ok" />
            <FlakyChart broken errorText="first crash" label="recovered-ok" />
          </Element>
        </Frame>
      </Editor>
    );

    const chartId = findNodeIdByName('FlakyChart');
    expect(screen.getByTestId('sibling').textContent).toBe('still-ok');
    expect(screen.getByTestId('custom-fallback').textContent).toContain(
      'first crash'
    );
    expect(
      screen.getByTestId('custom-fallback').getAttribute('data-phase')
    ).toBe('node');
    expect(errors).toHaveLength(1);
    expect(errors[0].nodeId).toBe(chartId);
    expect(errors[0].phase).toBe('node');
    expect(recoveries).toHaveLength(0);

    // Updating to another broken prop should catch again without falsely firing onRenderRecover
    act(() => {
      editorActions.setProp(chartId, (props: any) => {
        props.errorText = 'second crash';
      });
    });
    expect(screen.getByTestId('custom-fallback').textContent).toContain(
      'second crash'
    );
    expect(errors).toHaveLength(2);
    expect(recoveries).toHaveLength(0);

    // Fixing the prop should automatically reset the error boundary and fire onRenderRecover
    act(() => {
      editorActions.setProp(chartId, (props: any) => {
        props.broken = false;
      });
    });
    expect(screen.queryByTestId('custom-fallback')).toBeNull();
    expect(screen.getByTestId('flaky-chart').textContent).toBe('recovered-ok');
    expect(recoveries).toEqual([{ nodeId: chartId }]);
  });

  it('catches errors thrown by a custom onRender shell (phase=renderShell)', () => {
    const errors: NodeRenderErrorPayload[] = [];

    const BrokenShell = ({ render: inner }: { render: React.ReactElement }) => {
      const { name } = useNode((n) => ({ name: n.data.name }));
      if (name === 'FlakyChart') {
        throw new Error('shell blew up');
      }
      return <>{inner}</>;
    };

    render(
      <Editor
        resolver={{ Container, Sibling, FlakyChart }}
        onRender={BrokenShell}
        onRenderError={(payload) => errors.push(payload)}
      >
        <Frame>
          <Element is={Container} canvas>
            <Sibling label="shell-sibling-ok" />
            <FlakyChart broken={false} />
          </Element>
        </Frame>
      </Editor>
    );

    expect(screen.getByTestId('sibling').textContent).toBe('shell-sibling-ok');
    expect(screen.getByText('Component render error')).toBeTruthy();
    expect(errors).toHaveLength(1);
    expect(errors[0].phase).toBe('renderShell');
    expect(errors[0].error.message).toBe('shell blew up');
  });

  it('contains errors thrown by a faulty custom renderErrorFallback without double-throwing and recovers when fallback is replaced', () => {
    let fallbackRenderCount = 0;
    const CrashingFallback = () => {
      fallbackRenderCount += 1;
      throw new Error('fallback itself crashed');
    };

    const SafeReplacementFallback = ({
      error,
    }: NodeRenderErrorFallbackProps) => (
      <div data-testid="replacement-fallback">safe: {error.message}</div>
    );

    const { rerender } = render(
      <Editor
        resolver={{ Container, Sibling, FlakyChart }}
        renderErrorFallback={CrashingFallback}
      >
        <EditorBridge />
        <Frame>
          <Element is={Container} canvas>
            <Sibling label="safe-sibling" />
            <FlakyChart broken errorText="chart boom" />
          </Element>
        </Frame>
      </Editor>
    );

    expect(screen.getByTestId('sibling').textContent).toBe('safe-sibling');
    expect(screen.getByText('Component render error')).toBeTruthy();
    // React dev mode invokes a throwing function component twice inside a single render attempt,
    // so we verify componentDidCatch only logged the fallback failure once (no second reset/throw cycle).
    const fallbackCrashLogs = consoleErrorSpy.mock.calls.filter((args) =>
      String(args[0]).includes('renderErrorFallback threw for node')
    );
    expect(fallbackCrashLogs).toHaveLength(1);
    const countAfterInitialCatch = fallbackRenderCount;

    // Selecting the node does not re-trigger the faulty fallback
    const chartId = findNodeIdByName('FlakyChart');
    act(() => {
      editorActions.selectNode(chartId);
    });
    expect(fallbackRenderCount).toBe(countAfterInitialCatch);

    // Dynamically replacing renderErrorFallback updates already-errored nodes
    rerender(
      <Editor
        resolver={{ Container, Sibling, FlakyChart }}
        renderErrorFallback={SafeReplacementFallback}
      >
        <EditorBridge />
        <Frame>
          <Element is={Container} canvas>
            <Sibling label="safe-sibling" />
            <FlakyChart broken errorText="chart boom" />
          </Element>
        </Frame>
      </Editor>
    );
    expect(screen.getByTestId('replacement-fallback').textContent).toBe(
      'safe: chart boom'
    );

    // Dynamically clearing renderErrorFallback back to undefined restores built-in default fallback
    rerender(
      <Editor
        resolver={{ Container, Sibling, FlakyChart }}
        renderErrorFallback={undefined}
      >
        <EditorBridge />
        <Frame>
          <Element is={Container} canvas>
            <Sibling label="safe-sibling" />
            <FlakyChart broken errorText="chart boom" />
          </Element>
        </Frame>
      </Editor>
    );
    expect(screen.queryByTestId('replacement-fallback')).toBeNull();
    expect(screen.getByText('Component render error')).toBeTruthy();
  });

  it('tracks latest failed snapshot across consecutive crashes so undo back to initial props still retries', () => {
    let externalReady = false;
    const ExternalDependentWidget = ({ mode }: { mode: string }) => {
      const {
        connectors: { connect, drag },
      } = useNode();
      if (mode === 'always-broken' || !externalReady) {
        throw new Error(`failed:${mode}`);
      }
      return (
        <div
          ref={(el) => {
            if (el) connect(drag(el));
          }}
          data-testid="external-widget"
        >
          ok:{mode}
        </div>
      );
    };

    render(
      <Editor resolver={{ Container, ExternalDependentWidget }}>
        <EditorBridge />
        <Frame>
          <Element is={Container} canvas>
            <ExternalDependentWidget mode="initial" />
          </Element>
        </Frame>
      </Editor>
    );

    const widgetId = findNodeIdByName('ExternalDependentWidget');
    expect(screen.getByText('Component render error')).toBeTruthy();

    // Consecutive crash with different props updates failedSnapshotRef to 'always-broken'
    act(() => {
      editorActions.setProp(widgetId, (props: any) => {
        props.mode = 'always-broken';
      });
    });
    expect(screen.getByText('Component render error')).toBeTruthy();

    // External condition becomes healthy and user undoes back to the original 'initial' props reference
    externalReady = true;
    act(() => {
      editorActions.history.undo();
    });

    expect(screen.getByTestId('external-widget').textContent).toBe(
      'ok:initial'
    );
  });

  it('auto-recovers when children nodes or hydration timestamp change without double-mounting the recovered child', () => {
    let mountCount = 0;
    const ChildDependentContainer = ({
      children,
    }: {
      children?: React.ReactNode;
    }) => {
      const {
        nodes,
        connectors: { connect, drag },
      } = useNode((n) => ({ nodes: n.data.nodes }));
      React.useEffect(() => {
        mountCount += 1;
      }, []);
      if (!nodes.length) {
        throw new Error('empty container');
      }
      return (
        <div
          ref={(el) => {
            if (el) connect(drag(el));
          }}
          data-testid="child-dependent"
        >
          {children}
        </div>
      );
    };

    const recoveries: NodeRenderRecoverPayload[] = [];
    render(
      <Editor
        resolver={{ Container, Sibling, ChildDependentContainer }}
        onRenderRecover={(payload) => recoveries.push(payload)}
      >
        <EditorBridge />
        <Frame>
          <Element is={Container} canvas>
            <Element is={ChildDependentContainer} canvas />
          </Element>
        </Frame>
      </Editor>
    );

    const containerId = findNodeIdByName('ChildDependentContainer');
    expect(screen.getByText('Component render error')).toBeTruthy();

    // Adding a child node changes `node.data.nodes` -> auto-recovers and mounts exactly once
    act(() => {
      const siblingNode = editorQuery
        .parseReactElement(<Sibling label="added-child" />)
        .toNodeTree();
      editorActions.addNodeTree(siblingNode, containerId);
    });
    expect(screen.getByTestId('child-dependent')).toBeTruthy();
    expect(screen.getByTestId('sibling').textContent).toBe('added-child');
    expect(mountCount).toBe(1);
    expect(recoveries).toEqual([{ nodeId: containerId }]);

    // Re-hydrating via deserialize also resets a crashed tree cleanly
    const serialized = JSON.parse(editorQuery.serialize());
    serialized[containerId].nodes = [];
    act(() => {
      editorActions.deserialize(serialized);
    });
    expect(screen.getByText('Component render error')).toBeTruthy();

    const fixedSerialized = JSON.parse(editorQuery.serialize());
    const childId = 'restored-child';
    fixedSerialized[childId] = {
      type: { resolvedName: 'Sibling' },
      isCanvas: false,
      props: { label: 'hydrated-child' },
      displayName: 'Sibling',
      custom: {},
      parent: containerId,
      hidden: false,
      nodes: [],
      linkedNodes: {},
    };
    fixedSerialized[containerId].nodes = [childId];
    act(() => {
      editorActions.deserialize(fixedSerialized);
    });
    expect(screen.getByTestId('sibling').textContent).toBe('hydrated-child');
  });
});
