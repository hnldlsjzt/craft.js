import React, { Component, useEffect, useRef } from 'react';

import { EditorContext, EditorContextType } from '../editor/EditorContext';
import { useInternalEditor } from '../editor/useInternalEditor';
import {
  NodeId,
  NodeRenderErrorFallbackProps,
  NodeRenderErrorPhase,
  Options,
} from '../interfaces';
import { useInternalNode } from '../nodes/useInternalNode';

type FallbackSafetyProps = {
  nodeId: NodeId;
  resetKey: unknown;
  children: React.ReactNode;
};

type FallbackSafetyState = {
  hasError: boolean;
};

const DEFAULT_ERROR_BOX_STYLE: React.CSSProperties = {
  padding: 8,
  fontSize: 12,
  borderRadius: 4,
  color: '#ff4d4f',
  border: '1px dashed #ff4d4f',
  background: 'rgba(255, 77, 79, 0.06)',
};

const FALLBACK_OPTION_SUBSCRIPTION = {
  dependencies: [['options', 'renderErrorFallback']],
} as const;

type DefaultErrorBoxProps = {
  nodeId: NodeId;
  boxRef?: React.Ref<HTMLDivElement>;
};

const DefaultErrorBox = ({ nodeId, boxRef }: DefaultErrorBoxProps) => (
  <div
    ref={boxRef}
    data-craft-render-error="true"
    data-craft-node-id={nodeId}
    style={DEFAULT_ERROR_BOX_STYLE}
  >
    Component render error
  </div>
);

/**
 * Guards custom `renderErrorFallback` components so a faulty fallback itself
 * can never crash the surrounding editor or page tree.
 */
class FallbackSafetyBoundary extends Component<
  FallbackSafetyProps,
  FallbackSafetyState
> {
  state: FallbackSafetyState = { hasError: false };

  static getDerivedStateFromError(): FallbackSafetyState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    // eslint-disable-next-line no-console
    console.error(
      `[Craft.js] renderErrorFallback threw for node "${this.props.nodeId}":`,
      error,
      info
    );
  }

  componentDidUpdate(prevProps: FallbackSafetyProps) {
    if (
      this.state.hasError &&
      (prevProps.nodeId !== this.props.nodeId ||
        prevProps.resetKey !== this.props.resetKey)
    ) {
      this.setState({ hasError: false });
    }
  }

  render(): React.ReactNode {
    if (this.state.hasError) {
      return <DefaultErrorBox nodeId={this.props.nodeId} />;
    }

    return this.props.children;
  }
}

export const DefaultNodeRenderErrorFallback = ({
  nodeId,
  connectors,
}: NodeRenderErrorFallbackProps) => {
  const bindRef = (el: HTMLDivElement | null) => {
    if (!el) return;
    if (connectors?.connect && connectors?.drag) {
      connectors.connect(connectors.drag(el));
    } else if (connectors?.connect) {
      connectors.connect(el);
    }
  };

  return <DefaultErrorBox nodeId={nodeId} boxRef={bindRef} />;
};

type NodeErrorFallbackHostProps = {
  nodeId: NodeId;
  error: Error;
  errorInfo: React.ErrorInfo | null;
  phase: NodeRenderErrorPhase;
  onRetry: () => void;
};

/**
 * Mounted ONLY while a node is in error state:
 * - Subscribes strictly to `['nodes', id]` and `['options', 'renderErrorFallback']`
 *   (zero subscription cost for healthy nodes).
 * - Automatically resets the error boundary whenever `node.data` or `_hydrationTimestamp`
 *   changes, updating `failedSnapshotRef` prior to each retry so consecutive crashes
 *   never leave a stale snapshot behind.
 */
const NodeErrorFallbackHost = ({
  nodeId,
  error,
  errorInfo,
  phase,
  onRetry,
}: NodeErrorFallbackHostProps) => {
  const { nodeData, hydrationTimestamp, connectors } = useInternalNode(
    (node) => ({
      nodeData: node?.data,
      hydrationTimestamp: node?._hydrationTimestamp,
    })
  );

  const { renderErrorFallback } = useInternalEditor(
    (state) => ({
      renderErrorFallback: state.options.renderErrorFallback,
    }),
    FALLBACK_OPTION_SUBSCRIPTION
  );

  const failedSnapshotRef = useRef({
    nodeData,
    hydrationTimestamp,
  });

  useEffect(() => {
    const failed = failedSnapshotRef.current;
    if (
      nodeData !== failed.nodeData ||
      hydrationTimestamp !== failed.hydrationTimestamp
    ) {
      failedSnapshotRef.current = {
        nodeData,
        hydrationTimestamp,
      };
      onRetry();
    }
  }, [nodeData, hydrationTimestamp, onRetry]);

  const FallbackComponent =
    renderErrorFallback || DefaultNodeRenderErrorFallback;

  return (
    <FallbackSafetyBoundary nodeId={nodeId} resetKey={FallbackComponent}>
      <FallbackComponent
        nodeId={nodeId}
        error={error}
        errorInfo={errorInfo}
        phase={phase}
        nodeData={nodeData}
        connectors={connectors}
        retry={onRetry}
      />
    </FallbackSafetyBoundary>
  );
};

type NodeRenderErrorBoundaryProps = {
  nodeId: NodeId;
  phase: NodeRenderErrorPhase;
  children: React.ReactNode;
};

type NodeRenderErrorBoundaryState = {
  hasError: boolean;
  error: Error | null;
  errorInfo: React.ErrorInfo | null;
};

export class NodeRenderErrorBoundary extends Component<
  NodeRenderErrorBoundaryProps,
  NodeRenderErrorBoundaryState
> {
  static contextType = EditorContext;
  declare context: EditorContextType;

  /**
   * Tracks whether this boundary was previously in error state so recovery notification
   * fires in `componentDidUpdate` right after the recovered child commits cleanly,
   * without wrapping `children` in a temporary `<Fragment>` (which would unmount/remount DOM).
   */
  private wasFaulty = false;

  state: NodeRenderErrorBoundaryState = {
    hasError: false,
    error: null,
    errorInfo: null,
  };

  static getDerivedStateFromError(
    error: unknown
  ): Partial<NodeRenderErrorBoundaryState> {
    const normalized =
      error instanceof Error ? error : new Error(String(error));
    return {
      hasError: true,
      error: normalized,
    };
  }

  private getOptions(): Partial<Options> | undefined {
    try {
      return this.context?.query?.getOptions?.();
    } catch {
      return undefined;
    }
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    this.wasFaulty = true;
    const normalized =
      error instanceof Error ? error : new Error(String(error));
    this.setState({ error: normalized, errorInfo });
    // eslint-disable-next-line no-console
    console.error(
      `[Craft.js] Node "${this.props.nodeId}" failed during ${this.props.phase} render:`,
      normalized,
      errorInfo
    );

    const onRenderError = this.getOptions()?.onRenderError;
    if (onRenderError) {
      try {
        onRenderError({
          nodeId: this.props.nodeId,
          error: normalized,
          errorInfo,
          phase: this.props.phase,
        });
      } catch (callbackError) {
        // eslint-disable-next-line no-console
        console.error(
          `[Craft.js] onRenderError callback threw for node "${this.props.nodeId}":`,
          callbackError
        );
      }
    }
  }

  componentDidUpdate(prevProps: NodeRenderErrorBoundaryProps) {
    if (prevProps.nodeId !== this.props.nodeId && this.state.hasError) {
      this.wasFaulty = false;
      this.setState({
        hasError: false,
        error: null,
        errorInfo: null,
      });
      return;
    }

    if (!this.state.hasError && this.wasFaulty) {
      this.wasFaulty = false;
      const onRenderRecover = this.getOptions()?.onRenderRecover;
      if (onRenderRecover) {
        try {
          onRenderRecover({ nodeId: this.props.nodeId });
        } catch (callbackError) {
          // eslint-disable-next-line no-console
          console.error(
            `[Craft.js] onRenderRecover callback threw for node "${this.props.nodeId}":`,
            callbackError
          );
        }
      }
    }
  }

  private handleRetry = () => {
    if (!this.state.hasError) return;
    this.setState({
      hasError: false,
      error: null,
      errorInfo: null,
    });
  };

  render(): React.ReactNode {
    if (this.state.hasError && this.state.error) {
      return (
        <NodeErrorFallbackHost
          nodeId={this.props.nodeId}
          error={this.state.error}
          errorInfo={this.state.errorInfo}
          phase={this.props.phase}
          onRetry={this.handleRetry}
        />
      );
    }

    return this.props.children;
  }
}
