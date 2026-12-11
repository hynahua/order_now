import { CfnOutput, Stack, Tags } from 'aws-cdk-lib';
import type { StackProps } from 'aws-cdk-lib';
import { StringParameter } from 'aws-cdk-lib/aws-ssm';
import type { Construct } from 'constructs';
import { PROJECT_NAME, SSM_PREFIX } from './config.ts';

export interface OrderNowStackProps extends StackProps {
  /** 环境名，比如 dev。会写进标签和 SSM 参数。 */
  readonly stage: string;
}

/**
 * 第 0 步的「空栈」：只放一个 SSM 参数，用来确认 bootstrap 和部署链路是通的。
 * 后面每一步的资源（S3、Lambda、DynamoDB……）都往这里加。
 */
export class OrderNowStack extends Stack {
  constructor(scope: Construct, id: string, props: OrderNowStackProps) {
    super(scope, id, props);

    Tags.of(this).add('Project', PROJECT_NAME);
    Tags.of(this).add('Stage', props.stage);

    const stageParam = new StringParameter(this, 'StageParameter', {
      parameterName: `${SSM_PREFIX}/${props.stage}/stage`,
      stringValue: props.stage,
      description: `${PROJECT_NAME} 部署标记：能读到它说明栈已经部署成功`,
    });

    new CfnOutput(this, 'StageParameterName', {
      value: stageParam.parameterName,
    });
  }
}
